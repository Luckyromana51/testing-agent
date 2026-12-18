import type { BrowserContext, Frame, Locator, Page } from "playwright";
import type { Login } from "../types.js";
import { codeInEmail, secondsLeft, totp } from "../app/totp.js";
import { newVars, parseSteps, runStep, waitForEmail } from "./journeys.js";
import { validateTarget } from "./urls.js";
import { messagesSeen, proveSignedIn, REFUSED, TOAST_WATCH } from "./verify-login.js";

/** Fields that usually hold the user name or email, best guesses first. */
const USER_FIELDS = [
  'input[autocomplete="username"]',
  'input[autocomplete="email"]',
  'input[type="email"]',
  'input[name*="email" i]',
  'input[name*="user" i]',
  'input[name*="login" i]',
  'input[id*="email" i]',
  'input[id*="user" i]',
  'input[id*="login" i]',
  'input[type="text"]',
  "input:not([type])",
  'input[type="tel"]',
];
const PASSWORD = 'input[type="password"]';
const FORM_SUBMIT = ['button[type="submit"]', 'input[type="submit"]', "button:not([type])"];
const SUBMIT_NAME = /^\s*(log\s?in|sign\s?in|continue|next|submit|enter|go)\b/i;
const CAPTCHA =
  'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, .cf-turnstile';
const ONE_TIME_CODE =
  'input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="2fa" i], input[name*="totp" i], input[id*="otp" i]';
const MESSAGE = '[role="alert"], .error, .alert-danger, .alert-error, .invalid-feedback, .text-danger, .notice-error, #login_error';

/** A sign-in that did not work. The message says what to change; it never holds the password. */
export class LoginError extends Error {}

async function firstVisible(scope: Page | Frame | Locator, selectors: string[]): Promise<Locator | undefined> {
  for (const sel of selectors) {
    const all = scope.locator(sel);
    const n = Math.min(await all.count(), 10);
    for (let i = 0; i < n; i++) {
      const el = all.nth(i);
      if (await el.isVisible().catch(() => false)) return el;
    }
  }
  return undefined;
}

async function visibleWithin(page: Page | Frame, selector: string, ms: number): Promise<Locator | undefined> {
  const el = page.locator(selector).first();
  try {
    await el.waitFor({ state: "visible", timeout: ms });
    return el;
  } catch {
    return undefined;
  }
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("load", { timeout: 15_000 }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
}

/** Presses the form's sign-in button, or Enter in the field when there is none. */
async function submit(page: Page | Frame, scope: Page | Frame | Locator, login: Login, field: Locator): Promise<void> {
  let button: Locator | undefined;
  if (login.submitSelector) {
    button = await visibleWithin(page, login.submitSelector, 5_000);
    if (!button) throw new LoginError(`The sign-in button "${login.submitSelector}" was not found on the page.`);
  } else if (scope !== page) {
    button = await firstVisible(scope, FORM_SUBMIT);
  } else {
    const byName = page.getByRole("button", { name: SUBMIT_NAME });
    button = (await byName.count()) ? byName.first() : undefined;
  }
  if (button) await button.click({ timeout: 10_000 });
  else await field.press("Enter");
}

/** What the page says after a failed sign-in, to help fix the saved login. */
async function explain(page: Page, fallback: string): Promise<LoginError> {
  if (await page.locator(CAPTCHA).count().catch(() => 0)) {
    return new LoginError(
      "The sign-in page has a CAPTCHA, which stops automated sign-in. Use a test account or test server without CAPTCHA, or allow-list this server's address.",
    );
  }
  const message = await firstVisible(page, [MESSAGE]);
  const toast = (await messagesSeen(page)).find((m) => REFUSED.test(m));
  const said = (toast ?? (message ? await message.innerText().catch(() => "") : "")).replace(/\s+/g, " ").trim().slice(0, 200);
  const invisible = await page.locator('.grecaptcha-badge, script[src*="recaptcha/api.js?render="], script[src*="recaptcha/enterprise.js"]').count().catch(() => 0);
  const hint = invisible ? " The page uses Google's invisible reCAPTCHA, which often refuses automated browsers without saying so: use a test account or server without it, or finish the sign-in by hand in the live view." : " Check the user name and password in the login settings.";
  return new LoginError(`${fallback}${said ? ` The page says: "${said}".` : ""}${hint}`);
}

export interface SignedIn {
  /** Where the site went after signing in. */
  landedUrl: string;
  /** The sign-in page's path, to notice when the site signs the agent out during the test. */
  loginPath: string;
  /** The two-step code typed, when the site asked for one. */
  code?: string;
  /** How the test knows the sign-in worked ("the user name shows on the page"), checked in this run. */
  proof?: string;
}

export interface SignInOptions {
  mailUrl?: string;
  signal?: AbortSignal;
  hints?: { username?: string; password?: string; submit?: string };
  /** Called when the site asks for the two-step code, before it is typed (to try skipping it). */
  beforeCode?: (page: Page) => Promise<void>;
  /** Type this code instead of a new one (to check a used code is refused). */
  fixedCode?: string;
  /** The sign-in page as soon as it opens (to show it in the live view). Returns a function that stops showing it. */
  onPage?: (page: Page) => Promise<(() => Promise<void>) | undefined>;
  /**
   * When the sign-in does not work by itself (a CAPTCHA, a code with no saved secret, a form the
   * test cannot send): lets a person watching live finish it by hand. Resolves true when they say done.
   */
  handOver?: (page: Page, why: string) => Promise<boolean>;
}

/**
 * Signs in through the site's own sign-in form in this browser context, so every page and agent
 * afterwards runs with the session. Handles one-page and two-step (email, then password) forms.
 */
export async function signIn(
  context: BrowserContext,
  login: Login,
  log: (m: string) => void = () => {},
  opts: SignInOptions = {},
): Promise<SignedIn> {
  if (!login.loginUrl || !login.username || (!login.password && !login.steps)) {
    throw new LoginError("The saved login is missing the sign-in page, user name or password.");
  }
  const loginUrl = validateTarget(login.loginUrl);
  const page = await context.newPage();
  // Short messages (toasts) that come and go are recorded, so a refusal is never missed.
  await page.addInitScript(TOAST_WATCH).catch(() => {});
  const startedAt = new Date().toISOString();
  const stopCast = await opts.onPage?.(page).catch(() => undefined);
  try {
    log(`Signing in at ${loginUrl} as ${login.username}`);
    if (login.steps?.trim()) {
      await signInWithSteps(page, loginUrl, login, opts.signal);
      await settle(page);
      let code: string | undefined;
      try {
        code = await twoStep(page, login, log, opts, startedAt);
        await confirmSignedIn(page, login);
      } catch (err) {
        if (!(err instanceof LoginError) || !opts.handOver || !(await opts.handOver(page, err.message))) throw err;
        await settle(page);
        await confirmSignedIn(page, login);
      }
      const proof = await prove(context, page, login, new URL(loginUrl).pathname);
      log(`Signed in with the sign-in steps and checked (${proof}); the site opened ${page.url().split("?")[0]}`);
      return { landedUrl: page.url(), loginPath: new URL(loginUrl).pathname, proof, ...(code ? { code } : {}) };
    }
    const res = await page.goto(loginUrl, { waitUntil: "load", timeout: 30_000 }).catch((err: Error) => {
      throw new LoginError(`Could not open the sign-in page: ${err.message.split("\n")[0]}`);
    });
    if (res && res.status() >= 400) throw new LoginError(`The sign-in page answered HTTP ${res.status()}.`);
    await settle(page);
    // The sign-in form may sit in a frame (Salesforce Visualforce pages, Zoho's embedded sign-in,
    // sign-in boxes from an identity provider): use the frame that holds it.
    const root = await signInFrame(page, login, opts.hints);
    if (root !== page.mainFrame()) log("The sign-in form is inside a frame; signing in there");

    let password = login.passwordSelector
      ? await visibleWithin(root, login.passwordSelector, 10_000)
      : await firstVisible(root, [...(opts.hints?.password ? [opts.hints.password] : []), PASSWORD]);
    if (login.passwordSelector && !password) throw new LoginError(`The password field "${login.passwordSelector}" was not found on the sign-in page.`);
    const form = password?.locator("xpath=ancestor::form[1]");
    const scope: Frame | Locator = form && (await form.count()) ? form : root;

    const user = login.usernameSelector
      ? await visibleWithin(root, login.usernameSelector, 10_000)
      : await firstVisible(scope, [...(opts.hints?.username ? [opts.hints.username] : []), ...USER_FIELDS]);
    if (!user) {
      throw new LoginError(
        login.usernameSelector
          ? `The user name field "${login.usernameSelector}" was not found on the sign-in page.`
          : "Could not find the user name or email field on the sign-in page. Add its CSS selector in the login settings.",
      );
    }
    await user.fill(login.username);

    if (!password) {
      // Two-step sign-in: the email first, then the password on the next screen.
      await submit(root, root, login, user);
      await settle(page);
      password = await visibleWithin(root.isDetached() ? page : root, PASSWORD, 10_000);
      if (!password) throw await explain(page, "No password field appeared on the sign-in page.");
    }
    await password.fill(login.password ?? "");
    const passwordScope: Frame | Locator = (await password.locator("xpath=ancestor::form[1]").count())
      ? password.locator("xpath=ancestor::form[1]")
      : root;
    const before = page.url();
    await submit(root, passwordScope, login, password);
    let outcome = await afterSubmit(page, root, before);
    if (outcome === "nothing") {
      // The button did not seem to do anything: some forms only send on Enter, or from their own submit.
      log("Nothing changed after pressing the sign-in button; trying Enter in the password field");
      if (!root.isDetached() && (await password.isVisible().catch(() => false))) await password.press("Enter").catch(() => {});
      outcome = await afterSubmit(page, root, before);
      if (outcome === "nothing" && !root.isDetached()) {
        await password.evaluate((el) => (el as HTMLInputElement).form?.requestSubmit()).catch(() => {});
        outcome = await afterSubmit(page, root, before);
      }
    }
    await settle(page);

    let code: string | undefined;
    try {
      code = await twoStep(page, login, log, opts, startedAt);
      await confirmSignedIn(page, login, root !== page.mainFrame(), outcome === "nothing");
    } catch (err) {
      if (!(err instanceof LoginError) || !opts.handOver) throw err;
      log("The sign-in needs a person: waiting for someone watching live to finish it by hand");
      if (!(await opts.handOver(page, err.message))) throw err;
      await settle(page);
      await confirmSignedIn(page, login, root !== page.mainFrame());
      log("Finished by hand in the live view");
    }
    const proof = await prove(context, page, login, new URL(loginUrl).pathname);
    log(`Signed in and checked (${proof}); the site opened ${page.url().split("?")[0]}`);
    return { landedUrl: page.url(), loginPath: new URL(loginUrl).pathname, proof, ...(code ? { code } : {}) };
  } finally {
    await stopCast?.().catch(() => {});
    await page.close().catch(() => {});
  }
}

/**
 * After the sign-in button: waits (up to 12 s) for a sign of what happened. "moved": the address
 * changed or the form went away; "said": the page shows a message, a code field or a CAPTCHA;
 * "nothing": the same page with the same form, so the button may not have sent it.
 */
async function afterSubmit(page: Page, root: Frame, before: string): Promise<"moved" | "said" | "nothing"> {
  const until = Date.now() + 12_000;
  await page.waitForTimeout(400);
  while (Date.now() < until) {
    if (page.url() !== before || root.isDetached()) return "moved";
    if (!(await firstVisible(root, [PASSWORD]).catch(() => undefined))) return "moved";
    if (await firstVisible(page, [MESSAGE, ONE_TIME_CODE, CAPTCHA]).catch(() => undefined)) return "said";
    if ((await messagesSeen(page)).some((m) => REFUSED.test(m))) return "said";
    if (root !== page.mainFrame() && (await firstVisible(root, [MESSAGE]).catch(() => undefined))) return "said";
    await page.waitForTimeout(500);
  }
  return "nothing";
}

/**
 * The frame that holds the sign-in form: the page itself when its own fields are there, otherwise
 * the first frame (same site or not, like an identity provider's box) with a password or user field.
 */
export async function signInFrame(page: Page, login: Login, hints?: SignInOptions["hints"]): Promise<Frame> {
  const main = page.mainFrame();
  const wanted = [login.passwordSelector ?? PASSWORD, ...(login.usernameSelector ? [login.usernameSelector] : []), ...(hints?.password ? [hints.password] : [])];
  if (await firstVisible(main, wanted)) return main;
  // Frames load after the page: give them a moment.
  for (let i = 0; i < 6; i++) {
    for (const f of page.frames()) {
      if (f === main || f.isDetached()) continue;
      if (await firstVisible(f, wanted).catch(() => undefined)) return f;
    }
    if (page.frames().length <= 1) break;
    await page.waitForTimeout(500);
  }
  if (await firstVisible(main, USER_FIELDS)) return main;
  for (const f of page.frames()) {
    if (f !== main && !f.isDetached() && (await firstVisible(f, USER_FIELDS.slice(0, 6)).catch(() => undefined))) return f;
  }
  return main;
}

/** The saved sign-in steps, in journey words, with {{username}}, {{password}} and {{code}}. Forms may be sent. */
async function signInWithSteps(page: Page, loginUrl: string, login: Login, signal?: AbortSignal): Promise<void> {
  let steps;
  try {
    steps = parseSteps(login.steps!);
  } catch (err) {
    throw new LoginError(`The sign-in steps: ${(err as Error).message}`);
  }
  await page.goto(loginUrl, { waitUntil: "load", timeout: 30_000 }).catch((err: Error) => {
    throw new LoginError(`Could not open the sign-in page: ${err.message.split("\n")[0]}`);
  });
  const vars = newVars({ login });
  for (const step of steps) {
    signal?.throwIfAborted();
    try {
      await runStep(page, step, page.url(), vars, signal);
    } catch (err) {
      const text = /\{\{\s*(password|code)\s*\}\}/i.test(step.text) ? step.text.replace(/=.*$/, "= ••••••") : step.text;
      throw new LoginError(`Sign-in step ${step.line} ("${text}") did not work: ${(err as Error).message.split("\n")[0].slice(0, 200)}`);
    }
  }
}

/**
 * Two-step verification: when the site asks for a one-time code, type the code made from the saved
 * secret (like an authenticator app), or the code emailed to the test mailbox.
 */
async function twoStep(page: Page, login: Login, log: (m: string) => void, opts: SignInOptions, since: string): Promise<string | undefined> {
  const field = await firstVisible(page, [ONE_TIME_CODE]);
  if (!field) return undefined;
  await opts.beforeCode?.(page);
  let code: string | undefined;
  if (opts.fixedCode) {
    code = opts.fixedCode;
  } else if (login.totpSecret && login.codeFrom !== "email") {
    // A code about to change may be refused by the time it arrives.
    if (secondsLeft(login.totpSecret) < 3) await page.waitForTimeout(3_500);
    code = totp(login.totpSecret);
    log("The site asks for a two-step code: typing the code made from the saved secret");
  } else if (login.codeFrom === "email") {
    if (!opts.mailUrl) throw new LoginError('The sign-in sends a code by email, but the test mailbox is off. Turn on "Test mailbox (Mailpit)" in Owner panel > Modules, and give the test account an address the mailbox catches.');
    log(`The site asks for a code: waiting for the email to ${login.username}`);
    const email = await waitForEmail({ url: opts.mailUrl, address: login.username! }, undefined, 60_000, opts.signal).catch(() => {
      throw new LoginError(`No email with a code came to ${login.username} within a minute.`);
    });
    code = codeInEmail(`${email.subject}\n${email.text}\n${email.html.replace(/<[^>]+>/g, " ")}`);
    if (!code) throw new LoginError(`The email "${email.subject}" has no code in it.`);
    void since;
  } else {
    throw new LoginError(
      "The site asks for a one-time code (two-step verification) after the password. Save the account's two-step secret (the text under the QR code) in the login settings, choose \"code by email\" with the test mailbox, or use a test account without two-step verification.",
    );
  }
  await field.fill(code);
  const form = field.locator("xpath=ancestor::form[1]");
  const scope: Page | Locator = (await form.count()) ? form : page;
  const button = scope === page ? undefined : await firstVisible(scope, FORM_SUBMIT);
  const byName = page.getByRole("button", { name: /^\s*(verify|confirm|continue|submit|sign\s?in|log\s?in|next)\b/i });
  if (button) await button.click({ timeout: 10_000 });
  else if (await byName.count()) await byName.first().click({ timeout: 10_000 });
  else await field.press("Enter");
  await settle(page);
  if (await page.locator(ONE_TIME_CODE).first().isVisible().catch(() => false)) {
    throw await explain(page, "The site did not accept the two-step code. Check the saved secret, and that the server's clock is right.");
  }
  return code;
}

async function confirmSignedIn(page: Page, login: Login, framed = false, nothingHappened = false): Promise<void> {
  const stuck = nothingHappened
    ? "Pressing the sign-in button changed nothing the test could see: the same page and form stayed for 12 seconds, also after Enter. The button may not be a normal button (add its CSS selector in the login settings), the site may block automated browsers (an invisible CAPTCHA), or the password was refused without a message. Watch the test live to see it, and finish the sign-in by hand there if needed."
    : "The sign-in form is still showing after submitting it, so the sign-in did not work.";
  if (login.successText) {
    const found = await page
      .getByText(login.successText, { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    if (!found) throw await explain(page, `After signing in, the page does not show "${login.successText}".`);
  } else if (await visibleWithin(page, PASSWORD, 1_000)) {
    throw await explain(page, stuck);
  } else if (framed) {
    // The form was in a frame: it is still there when the sign-in did not work.
    for (const f of page.frames()) {
      if (f === page.mainFrame() || f.isDetached()) continue;
      if (await firstVisible(f, [PASSWORD]).catch(() => undefined)) {
        const said = await firstVisible(f, [MESSAGE]).then((m) => m?.innerText().catch(() => "")).catch(() => "");
        throw new LoginError(`${stuck}${said ? ` The page says: "${said.replace(/\s+/g, " ").trim().slice(0, 200)}".` : ""} Check the user name and password in the login settings.`);
      }
    }
  }
}

/** Proves the sign-in in this run (see verify-login.ts), as a LoginError when it did not work. */
async function prove(context: BrowserContext, page: Page, login: Login, loginPath: string): Promise<string> {
  try {
    return (await proveSignedIn(context, page, login, page.url(), loginPath)).how;
  } catch (err) {
    throw new LoginError((err as Error).message);
  }
}
