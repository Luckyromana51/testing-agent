import { downloadInfo, downloadLine } from "../agents/web/download-info.js";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { carriesFile } from "./tool-coverage.js";
import { isInfraUrl, isOwnBlock, passChallenge } from "../infra-noise.js";
import { TOAST_WATCH } from "../runner/verify-login.js";
import path from "node:path";
import type { Browser, BrowserContext, Download, Locator, Page } from "playwright";
import { healLocator } from "../runner/heal.js";
import { COMPONENTS_JS } from "./discover.js";
import { checkOutput } from "./outputs.js";
import { registrableDomain } from "../agents/web/domain.js";
import { guard, isAdCall, isFormBody, NEVER_CLICK, type WriteMode } from "./safety.js";
import type { Action, OutputCheck, OutputExpectation, StepRecord, TestCase } from "./types.js";
import { getReady, mainButton, MESSAGES_JS, pressAndWait, type Got } from "./tool-steps.js";
import { FILE_SEND_JS, fileSendKind, keyboardTool, tryControls, type KeyboardToolReport } from "./tool-controls.js";
import { pickerFiles } from "./testfiles.js";
import { newEmail } from "./features.js";
import { canvasJourney, GL_WATCH_JS, hostileSearch, pageControls, type CanvasReport, type HostileReport, type PageControlsReport } from "./journeys.js";
import { CLOSE_DIALOG_JS, closePopup, fillForm, fillNote, FORM_JS, keyboardForm, TEST_PERSON, type FillReport, type FormState, type KeyboardReport } from "./forms.js";


/*
 * Act: does a test case in a real browser, step by step, and keeps the proof a tester would
 * attach: a screenshot after every step, the console errors, the failed calls, the network log
 * (HAR), the accessibility tree at the end, the files downloaded (and what was found in them),
 * and the tracking events that fired.
 */

export interface RunData {
  steps: StepRecord[];
  outputs: OutputCheck[];
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  /** Practice-site run: what the product-list check saw when every product worked. */
  catalogue?: string;
  /** Round 11: after the sort control was used, whether the list (or the address) changed. */
  sortChanged?: boolean;
  /** Round 11 (A7): after a search with no matches, the list or table that emptied ("12 rows → 0"). */
  emptyList?: string;
  /** Round 11 (A6): what the store journey's Remove did in the cart. */
  cartRemoved?: "removed" | "unchanged" | "no-button";
  /** Round 11 (B11): the tool's controls, and which were pressed or changed (and one that broke the page). */
  toolControls?: { total: number; tried: string[]; broke?: string };
  /** Round 11 (B12): sends that carried the uploaded file's own bytes (a "works in your browser" tool must have none). */
  fileSentTo?: string[];
  /** Round 11 (B12): file-sized data (a Blob or raw bytes, not the same size as the file added) a page sent. */
  dataSentTo?: string[];
  /** Round 11 (B12): sends that went over plain HTTP. */
  insecureSends?: string[];
  /** Round 11 (B14): how long the tool took from the press to the file, and the sizes in and out. */
  timing?: { ms: number; inBytes: number; outBytes?: number };
  /** Round 11 (B13): the browser engine the case needed could not be started (not installed here). */
  engineMissing?: string;
  /** Round 11 (B13): the keyboard-only run of a tool. */
  keyboardTool?: KeyboardToolReport;
  /** Round 10: what the keyboard-only journey through a form saw. */
  keyboard?: KeyboardReport;
  /** Round 12 (B14): each odd or hostile text typed into the search box, and what the page did. */
  hostile?: HostileReport;
  /** Round 12 (B15): the 3D or canvas journey. */
  canvas?: CanvasReport;
  /** Round 12: each of the page's own controls pressed once. */
  pageControls?: PageControlsReport;
  /** Requests safe mode stopped. */
  stopped: string[];
  /** Tracking events seen (GA4 page_view, Meta PageView...). */
  tracking: string[];
  /** Messages that appeared on the page after the actions (alerts, toasts, field errors). */
  messages: string[];
  downloads: number;
  har?: string;
  tree?: string;
  finalUrl: string;
  finalText: string;
  ms: number;
  /** The step that could not be done, if any. */
  failedStep?: number;
  /**
   * What a visitor can use on the screen at the end (round 6): date and time fields, a calendar,
   * booking widgets in a frame. A "Book a meeting" panel that opens on the same page counts.
   */
  controls?: {
    dateTime: number;
    calendar: boolean;
    bookingFrame: string;
    /** Round 9: contact fields (name, email, phone) on screen or in an open panel, by kind. */
    contact?: string[];
    /** Round 9: a step-by-step form ("1 Contact → 2 Schedule"), as the page words it. */
    wizard?: string;
    /** Round 9: meeting choices on screen (Google Meet, Zoom, Calendly…). */
    meetingTypes?: string[];
    /** Round 9: a "Choose a time" kind of button, by its words. */
    timeButton?: string;
    /** Round 9: an open dialog or panel. */
    dialog?: boolean;
  };
  /** Round 7: what a second, different method saw (the raw page from the server, with no browser). */
  proof?: string;
  /** Round 7: the case made up a server error in the browser ("server-error"): those 500s are not the site's. */
  simulated?: boolean;
  /** Round 8: the case made the server slow in the browser ("slow-server"). */
  slowed?: boolean;
  /** Round 8: messages that showed while the tool worked (after its button was pressed). */
  during?: string[];
  /** Round 8: signs the tool was working while it waited (a spinner, a greyed-out button). */
  busy?: string[];
  /** Round 8: every message the page showed during the case, after each step (the evidence of what the page said). */
  seen?: string[];
  /** Round 8: every send (POST, PUT...) the page started while the server was made slow ("METHOD address"), to count double sends. */
  sends?: string[];
  /** Round 8: what happened to the second press of a double-click. */
  second?: string;
  /** Round 8: the cart's quantity box after a quantity was typed and the cart updated. */
  cart?: { value: string; valid: boolean; negative: string | null };
  /** Round 9: sends a reload or Back started again ("METHOD address"). */
  resent?: string[];
  /** Round 9: the form's send opened a new page (a classic form), not a call in the background. */
  docSend?: boolean;
  /** Round 9: the screen after a reload or Back. */
  afterNav?: { url: string; status: number; text: string; error?: string };
  /** Round 10: the form right after Send was pressed: each field, what the site and browser say about it, the banner. */
  form?: FormState;
  /** Round 10: what the test filled in the form, what it changed on purpose and what it could not fill. */
  filled?: FillReport;
  /** Round 10: sends stopped by test mode that carried the form's own values (not the page's other calls). */
  formStopped?: string[];
  /** Round 10: sends of the form's values the page started with no connection (they failed). */
  tried?: string[];
  /** Round 10: the case fills a form: only sends carrying the form's values count as the form's send. */
  formCase?: boolean;
}

export interface RunOptions {
  browser: Browser;
  artifactsDir: string;
  mode: WriteMode;
  /** Cookies of the signed-in session, when the case runs signed in. */
  storageState?: string;
  log: (m: string) => void;
  signal?: AbortSignal;
  /** Milliseconds between actions (polite speed). */
  pause?: number;
  /** Fills in the test files' paths by their id. */
  files?: Record<string, string>;
  /** Round 9: the test mailbox, for a form that verifies the email address with a code. */
  mailUrl?: string;
}

/** Which tracking event a beacon is. */
export function trackingEvent(url: string): string | null {
  try {
    const u = new URL(url);
    if (/google-analytics\.com|analytics\.google\.com/.test(u.host) && /\/g\/collect/.test(u.pathname)) return `GA4 ${u.searchParams.get("en") ?? "event"} (${u.searchParams.get("tid") ?? "?"})`;
    if (/google-analytics\.com/.test(u.host) && /\/collect/.test(u.pathname)) return `Universal Analytics ${u.searchParams.get("t") ?? "hit"}`;
    if (/facebook\.com/.test(u.host) && u.pathname === "/tr" || /facebook\.com\/tr\//.test(url)) return `Meta Pixel ${u.searchParams.get("ev") ?? "event"}`;
    if (/googleadservices\.com|doubleclick\.net/.test(u.host) && /conversion|pagead/.test(u.pathname)) return "Google Ads conversion";
    if (/googletagmanager\.com/.test(u.host) && /gtm\.js/.test(u.pathname)) return `GTM container loaded (${u.searchParams.get("id") ?? "?"})`;
    if (/linkedin\.com/.test(u.host) && /\/(px|collect)/.test(u.pathname)) return "LinkedIn Insight event";
    if (/clarity\.ms/.test(u.host) && /collect/.test(u.pathname)) return "Microsoft Clarity";
  } catch {
    /* not a URL */
  }
  return null;
}


/** Cases whose result is a message: the test waits up to 5 s for one, toasts included (Round 7, Lucky). */
const WAITS_FOR_MESSAGE = new Set(["login-wrong-password", "signup-validation", "contact-validation", "forgot-password", "newsletter", "upload-wrong-type", "upload-nothing", "upload-edge", "form-combos", "form-offline", "form-server-error", "retry-after-error", "cart-coupon", "cart-quantity"]);

const ACCEPT_WORDS = /accept|agree|allow|got it|^ok|okay|i understand|continue/i;
export const BANNER = "[id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [aria-label*=cookie i], #onetrust-banner-sdk, #CybotCookiebotDialog, .cky-consent-container";

/**
 * Marks the page's real cookie banners (data-glv-banner) and returns how many show. Round 10: a
 * form's own "I agree to the terms" box (class "consent") is not a cookie banner, so a banner is
 * outside every form, has no text fields, speaks of cookies, consent, privacy or tracking, and
 * offers a choice. Only the outermost match counts.
 */
export const MARK_BANNER_JS = `(function () {
  document.querySelectorAll("[data-glv-banner]").forEach(function (e) { e.removeAttribute("data-glv-banner"); });
  var n = 0;
  document.querySelectorAll(${JSON.stringify(BANNER)}).forEach(function (e) {
    if (e.closest("form") || e.querySelector("input[type=email], input[type=text], textarea")) return;
    if (e.parentElement && e.parentElement.closest("[data-glv-banner]")) return;
    var r = e.getBoundingClientRect(), cs = getComputedStyle(e);
    if (!r.width || !r.height || cs.visibility === "hidden" || cs.display === "none" || e.hidden) return;
    var words = ((e.innerText || "") + " " + (e.getAttribute("aria-label") || "") + " " + (e.id || "") + " " + (typeof e.className === "string" ? e.className : "")).toLowerCase();
    if (!/cookie|consent|privacy|gdpr|tracking/.test(words) || !/accept|agree|allow|reject|decline|got it|ok/i.test(e.innerText || "")) return;
    e.setAttribute("data-glv-banner", "1");
    n++;
  });
  return n;
})()`;

/**
 * Tasks about a pop-up itself: the pop-up stays open for them. The cookie banner's own task is not
 * one: the closer never touches a cookie banner, and a welcome pop-up over it must go first.
 */
const POPUP_KINDS = new Set<string>(["modal", "chat-widget", "newsletter"]);

const isSelector = (t: string) => /^(css=|xpath=|\/\/|#|\.|\[|[a-z]+\[|[a-z]+[#.][\w-])/i.test(t) || /^(input|button|a|form|select|textarea)(\[|$)/i.test(t);

/** Splits a CSS selector list at its top-level commas (not inside brackets, :not(...) or quotes). */
export function selectorParts(css: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const ch of css) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Finds what a step points at, the way a person would: by role and name, label, placeholder, text; then the closest match. */
export async function locate(page: Page, target: string, kind: "click" | "field"): Promise<{ locator: Locator; how?: string }> {
  if (target === "@action") {
    // Round 8: the tool's main button as a person spots it (its words match the heading, or say
    // what the tool does), in the page's content, not the menu: "Remove pages" counts too.
    const m = await mainButton(page);
    if (!m) throw new Error('Could not find "@action" on the page (no Convert, Merge, Remove... button)');
    if (m.disabled) throw new Error(`The "${m.text}" button is disabled (not enabled until a file is chosen)`);
    return { locator: page.locator('[data-glv-main="1"]').first(), how: m.text };
  }
  if (target === "@accept") {
    await page.evaluate(MARK_BANNER_JS).catch(() => 0);
    const scope = page.locator("[data-glv-banner]");
    const re = ACCEPT_WORDS;
    const l = scope.locator("button, [role=button], input[type=submit], input[type=button], a.btn, a.button, a[class*=btn]").filter({ hasText: re }).filter({ visible: true });
    const byValue = scope.locator("input[type=submit], input[type=button]").filter({ visible: true });
    if ((await l.count().catch(() => 0)) > 0) return { locator: l.first() };
    for (let i = 0; i < Math.min(await byValue.count().catch(() => 0), 5); i++) {
      const v = (await byValue.nth(i).getAttribute("value")) ?? "";
      if (re.test(v)) return { locator: byValue.nth(i) };
    }
    // Practice run (Juice Shop: "Me want it!"): a playful label. The common consent tools name their
    // accept button in its class or id (cookieconsent's cc-allow / cc-dismiss, OneTrust, Cookiebot,
    // CookieYes); a banner with one button only offers that one choice.
    const byName = scope.locator(".cc-allow, .cc-dismiss, #onetrust-accept-btn-handler, #CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll, [data-cky-tag=accept-button], button[id*=accept i], button[class*=accept i], [role=button][class*=accept i]").filter({ visible: true });
    if ((await byName.count().catch(() => 0)) > 0) return { locator: byName.first() };
    const only = scope.locator("button, [role=button], input[type=submit], input[type=button]").filter({ visible: true });
    if ((await only.count().catch(() => 0)) === 1 && !/reject|decline|deny|refuse|settings|preferences|manage|customi[sz]e|more|learn|close|^\s*[×✕✖x]\s*$/i.test(`${(await only.first().innerText().catch(() => "")) || ""} ${(await only.first().getAttribute("aria-label").catch(() => "")) || ""}`.trim())) return { locator: only.first() };
    throw new Error(`Could not find "${target}" on the page`);
  }
  if (isSelector(target)) {
    // Practice run (Juice Shop): "form button[type=submit], form button" means "the submit button,
    // else any button". As one CSS list the page's order wins, and the password's eye button came
    // first, so the test pressed it instead of Log in. Each part is tried in turn, visible first.
    const css = target.replace(/^css=/, "");
    const parts = /^(xpath=|\/\/)/.test(css) ? [] : selectorParts(css);
    if (parts.length > 1)
      for (const part of parts) {
        const l = page.locator(part).filter({ visible: true });
        if ((await l.count().catch(() => 0)) > 0) return { locator: l.first() };
      }
    return { locator: page.locator(css).first() };
  }
  const tries: Locator[] =
    kind === "field"
      ? [page.getByLabel(target, { exact: false }), page.getByPlaceholder(target, { exact: false }), page.getByRole("textbox", { name: target }), page.locator(`[name="${target.replace(/"/g, "")}"]`)]
      : [
          page.getByRole("button", { name: target, exact: false }),
          page.getByRole("link", { name: target, exact: false }),
          page.getByRole("menuitem", { name: target, exact: false }),
          page.getByRole("tab", { name: target, exact: false }),
          page.getByText(target, { exact: false }),
        ];
  for (const l of tries) {
    const visible = l.filter({ visible: true });
    if ((await visible.count().catch(() => 0)) > 0) return { locator: visible.first() };
  }
  const healed = await healLocator(page, target, kind);
  if (healed) return { locator: healed.locator, how: healed.how };
  throw new Error(`Could not find "${target}" on the page`);
}

function describeStep(a: Action, files: Record<string, string>): string {
  switch (a.do) {
    case "open":
      return `Open ${a.url}`;
    case "click":
      if (a.twice) return a.target === "@submit" ? "Press the form's Send button twice quickly (like a double-click)" : a.target === "@action" ? "Press the tool's main button twice quickly (like a double-click)" : `Click ${a.label ?? `"${a.target}"`} twice quickly (like a double-click)`;
      return a.target === "@action" ? "Press the tool's main button (Convert / Start...)" : a.target === "@retry" ? "Press the button again (Try again, or the main button)" : a.target === "@accept" ? "Press Accept on the cookie banner" : a.target === "@menu" ? "Open the menu (the menu button on a phone)" : a.target === "@submit" ? "Press the form's Send button" : a.label ? `Click ${a.label}` : `Click "${a.target}"`;
    case "fill":
      return a.target.startsWith("@field:") ? (a.value === "" ? `Leave the ${a.target.slice(7)} field empty` : `Type "${a.value}" into the ${a.target.slice(7)} field`) : `Type "${a.value}" into "${a.target}"`;
    case "fill-form": {
      const changed = Object.entries(a.set ?? {}).map(([k, v]) => `the ${k} ${v === "" ? "left empty" : `set to "${v.length > 50 ? `${v.slice(0, 47)}...` : v}"`}`);
      return `Fill every field of the form with valid test data${changed.length ? `, except ${changed.join(" and ")}` : ""}`;
    }
    case "select":
      return a.value === "@next" ? "Choose another sort order" : `Choose "${a.value}" in ${/data-glv-/.test(a.target) ? "the list" : `"${a.target}"`}`;
    case "check":
      return `Tick "${a.target}"`;
    case "hidden":
      return a.target === "@banner" ? "Check the cookie banner is gone" : "Check the pop-up is closed";
    case "press":
      return `Press ${a.key}`;
    case "upload":
      return `Upload ${a.files.map((f) => path.basename(files[f] ?? f)).join(", ")}`;
    case "wait":
      return a.text ? `Wait for "${a.text}"` : `Wait ${Math.round((a.ms ?? 1000) / 1000)} s`;
    case "see":
      return `Check the page shows "${a.text}"`;
    case "menu-has":
      return `Wait for the menu to finish opening, then look for "${a.text}" in it`;
    case "not-see":
      return `Check the page does not show "${a.text}"`;
    case "url-has":
      return `Check the address has "${a.text}"`;
    case "download":
      if (a.twice && a.target === "@action") return "Press the tool's main button twice quickly (like a double-click), and save the file it gives back";
      return a.target === "@action" ? "Press the tool's main button and save the file it gives back" : a.target === "@retry" ? "Try again (the Try again button, or the main button) and save the file it gives back" : a.target ? `Click "${a.target}" and save the file` : "Save the file the site gives";
    case "screenshot":
      return `Take a picture${a.label ? `: ${a.label}` : ""}`;
    case "list-size":
      return a.phase === "before" ? "Count the rows or items in the page's list" : "Count them again";
    case "page-ok":
      return "Check the page opened without an error";
    case "phone":
      return "Switch to a phone-sized screen (390 x 844)";
    case "offline":
      return "Cut the internet connection (as on a train or in a lift)";
    case "online":
      return "Turn the internet connection back on";
    case "server-error":
      return a.times ? `Make the site's server answer "500 server error" to the next ${a.times === 1 ? "send" : `${a.times} sends`}, then work again (made up in the test browser: nothing reaches the site)` : 'Make the site\'s server answer "500 server error" from now on (made up in the test browser: nothing reaches the site)';
    case "slow-server":
      return `Make the site's server slow: each send waits ${Math.round(a.ms / 1000)} s before it goes (in the test browser)`;
    case "cart-quantity":
      return `In the cart, type ${a.value} into the quantity box and update the cart`;
    case "coupon":
      return `In the cart, type the made-up coupon code "${a.code}" and apply it`;
    case "open-cart":
      return "Open the cart (its link or icon)";
    case "cart-remove":
      return "In the cart, remove one product (its Remove, Delete or × button)";
    case "controls":
      return "Press or change each of the tool's own buttons, lists, switches and sliders once (move, rotate, remove, options...), watching for errors";
    case "keyboard-tool":
      return `With the keyboard only (no mouse): Tab to the file picker and open it with Enter, add ${a.files.map((f) => path.basename(files[f] ?? f)).join(", ")}, Tab to the main button and press Enter, and listen for the result being announced`;
    case "fill-checkout":
      return "Fill in the checkout details with test data (never card or payment fields), and check each field kept what was typed. Nothing is sent";
    case "keyboard-form":
      return "With the keyboard only (no mouse): press Tab from the top of the page, type into each field of the form as it gets focus, and Tab on to the send button. Nothing is sent";
    case "shop-catalogue":
      return a.check === "pictures" ? "Look at each product's picture in the list" : a.check === "add-remove" ? "Add each product to the cart, checking the cart count each time, then remove each one" : "Open each product from the list and check its page shows that product";
    case "visible":
      return `Check ${a.label ?? `"${a.target}"`} shows`;
    case "needs-login":
      return "Check the page asks to sign in (signed out, it must not show the signed-in page)";
    case "if-required":
      return `Check the form marks the ${a.target.replace(/^@field:/, "")} field as required`;
    case "if-field":
      return `Check the form has a ${a.target.replace(/^@field:/, "")} field`;
    case "fake-success":
      return 'Make the site\'s server answer "200 OK" to every send (made up in the test browser: nothing reaches the site)';
    case "reload":
      return "Refresh the page (F5)";
    case "back":
      return "Press the browser's Back button";
    case "expire-session":
      return "End the session (clear the cookies and saved sign-in data, as after a timeout)";
    case "other-tab-signout":
      return "Open the same page in a second tab, and sign out there (the first tab stays open)";
    case "app-link":
      return "Click a link in the app's menu (the next thing a user does)";
    case "watch-busy":
      return `Watch the page for ${Math.round(a.ms / 1000)} s for signs it is sending (a greyed-out button, "Sending…", a spinner)`;
    case "hostile-search":
      return "Type odd and hostile text into the search box and press Enter, from the page each time: very long text, only spaces, emoji, right-to-left text, quotes, tag-like text and 10,000 characters";
    case "canvas-3d":
      return "Use the large canvas or 3D view: drag across it, turn the mouse wheel over it, try the keyboard (Tab, arrow keys, its buttons), count the frames per second, read the browser's WebGL errors, and open the page again with WebGL turned off";
    case "page-controls":
      return "Press each of the page's own controls once (category filters, Save, an assistant or chat box, other buttons), watching what changes; one that changes nothing is pressed again with the keyboard";
  }
}

/** Waits for a download started by `start`, also when the site opens the file in a new tab. */
async function catchDownload(page: Page, context: BrowserContext, start: () => Promise<void>, timeout: number): Promise<{ download?: Download; url?: string }> {
  type Got = { download?: Download; url?: string } | null;
  const dl: Promise<Got> = page.waitForEvent("download", { timeout }).then((d) => ({ download: d })).catch(() => null);
  const popup: Promise<Got> = context
    .waitForEvent("page", { timeout })
    .then(async (p) => {
      await p.waitForLoadState("domcontentloaded").catch(() => {});
      return /\.(pdf|zip|png|jpe?g|docx?)(\?|$)|^blob:/i.test(p.url()) ? { url: p.url() } : null;
    })
    .catch(() => null);
  await start();
  const first = await Promise.race([dl, popup.then((p): Promise<Got> | Got => p ?? dl)]);
  return first ?? {};
}

/** Round 10: values only this case types into a form (a request carrying one sends the form). Pure. */
export function formMarks(tc: Pick<TestCase, "steps">): string[] {
  const typed = tc.steps.flatMap((x) => (x.do === "fill" && x.value.length >= 4 ? [x.value] : x.do === "fill-form" ? [x.email, ...Object.values(x.set ?? {}).filter((v) => v.length >= 4)] : []));
  const form = tc.steps.some((x) => x.do === "fill-form" || (x.do === "fill" && x.target.startsWith("@field:")));
  if (!form) return [];
  // The name and the message, not the email alone: a "verification status" check sends the email too.
  return [...new Set([TEST_PERSON.name, TEST_PERSON.message.slice(0, 40), "only for the testing purpose", ...typed.filter((v) => !/@/.test(v) || v.length < 4)])];
}

/** Does the case's steps, with evidence. */
export async function runCase(tc: TestCase, opts: RunOptions): Promise<RunData> {
  const started = Date.now();
  const caseDir = opts.artifactsDir;
  await mkdir(caseDir, { recursive: true });
  const harName = `tool-ai-tester-${tc.id}.har`;
  const context = await opts.browser.newContext({
    viewport: { width: 1366, height: 900 },
    acceptDownloads: true,
    recordHar: { path: path.join(caseDir, harName), content: "omit" },
    ...(opts.storageState ? { storageState: opts.storageState } : {}),
  });
  // Round 10: the test's own values, to tell the form's send from the page's other calls (an email
  // "verification status" check, analytics...).
  const marks = formMarks(tc);
  const g = await guard(context, opts.mode, marks);
  await context.addInitScript(TOAST_WATCH).catch(() => {});
  const data: RunData = {
    steps: [],
    outputs: [],
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    stopped: g.stopped,
    formStopped: g.formStopped,
    ...(marks.length ? { formCase: true } : {}),
    tracking: [],
    messages: [],
    downloads: 0,
    finalUrl: tc.url,
    finalText: "",
    ms: 0,
  };
  const page = await context.newPage();
  page.on("console", (m) => {
    // Round 8: the test's own blocks (safe mode) are not the site's errors.
    if (m.type() === "error" && data.consoleErrors.length < 30 && !isInfraUrl(m.location().url ?? "") && !isOwnBlock(m.text())) data.consoleErrors.push(m.text().slice(0, 300));
  });
  page.on("pageerror", (e) => {
    if (data.pageErrors.length < 20) data.pageErrors.push(e.message.slice(0, 300));
  });
  context.on("response", (r) => {
    // A 500 the test made up in the browser ("server-error") is not the site's.
    if (r.headers()["x-glv-simulated"]) return;
    if (r.status() >= 400 && data.failedRequests.length < 40 && !isInfraUrl(r.url())) data.failedRequests.push(`${r.status()} ${r.request().method()} ${r.url().slice(0, 200)}`);
  });
  context.on("request", (r) => {
    const ev = trackingEvent(r.url());
    if (ev && data.tracking.length < 60) data.tracking.push(ev);
  });
  const files = opts.files ?? {};
  const pause = opts.pause ?? 400;
  const state: StepState = {};
  // Round 11 (Lucky B12): a send that carries a file the test added, and a send over plain HTTP.
  context.on("request", (r) => {
    if (["GET", "HEAD", "OPTIONS"].includes(r.method())) return;
    if (r.url().startsWith("http:") && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(r.url()) && (data.insecureSends ??= []).length < 10) data.insecureSends.push(`${r.method()} ${r.url().replace(/[?#].*$/, "")}`);
    if (!state.uploadedBufs?.length || isAdCall(r.url())) return;
    let body: Buffer | null = null;
    try {
      body = r.postDataBuffer();
    } catch {
      body = null;
    }
    if (body && state.uploadedBufs.some((b) => carriesFile(body as Buffer, b)) && (data.fileSentTo ??= []).length < 10) data.fileSentTo.push(`${r.method()} ${r.url().replace(/[?#].*$/, "")}`);
  });
  // The network log has no bytes for a File or Blob body (an upload), so the page's own sends are watched too.
  if (tc.steps.some((s) => s.do === "upload" || s.do === "keyboard-tool")) {
    await context
      .exposeBinding("__glvFileSent", (_src, info: { url: string; how: string; size: number; name: string }) => {
        if (isAdCall(info.url)) return;
        const kind = fileSendKind(info.size, state.uploadedSizes ?? []);
        const line = `${info.how} ${String(info.url).replace(/[?#].*$/, "")} (${info.name ? `"${info.name}", ` : ""}${Math.max(1, Math.round(info.size / 1000))} KB)`;
        if (kind === "file" && (data.fileSentTo ??= []).length < 10 && !data.fileSentTo.includes(line)) data.fileSentTo.push(line);
        if (kind === "data" && (data.dataSentTo ??= []).length < 10 && !data.dataSentTo.includes(line)) data.dataSentTo.push(line);
      })
      .catch(() => {});
    await context.addInitScript(FILE_SEND_JS).catch(() => {});
  }
  // Round 12 (B15): which canvases get a WebGL context, and lost contexts, from the first script on.
  if (tc.steps.some((s) => s.do === "canvas-3d")) await context.addInitScript(GL_WATCH_JS).catch(() => {});
  const shoot = async (n: number) => {
    const name = `tool-ai-tester-${tc.id}-s${n}.jpg`;
    await page.screenshot({ path: path.join(caseDir, name), type: "jpeg", quality: 60 }).catch(() => {});
    return name;
  };

  try {
    // Round 11 (Lucky A5): a page that does not open in time is opened once more before the task
    // says "Could not test" (ad-heavy pages often stall once, then open).
    await page.goto(tc.url, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(async (e: Error) => {
      if (!/timeout|ERR_TIMED_OUT|ERR_CONNECTION_(RESET|CLOSED)|ERR_NETWORK_CHANGED|ERR_EMPTY_RESPONSE/i.test(e.message)) throw e;
      await page.waitForTimeout(2000);
      await page.goto(tc.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    });
    // Round 7: Cloudflare's bot check finishes by itself in a real browser; wait for it.
    if (!(await passChallenge(page))) throw new Error("Could not test: Cloudflare's bot check (\"Just a moment...\") did not let the test browser in. Allow GLV's server address in Cloudflare.");
    await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
    // The explorer's marks (data-glv-c) are put on again, in the same order, in this fresh browser.
    await page.waitForTimeout(600);
    await page.evaluate(COMPONENTS_JS).catch(() => {});
    // Round 6: a form that loads late gets its mark late too, as the explorer saw it on its second
    // look. Wait for the parts this case needs (up to 6 s), marking again as they appear.
    const wanted = [...new Set(tc.steps.flatMap((x) => `${"target" in x ? x.target : ""} ${"scope" in x ? (x.scope ?? "") : ""}`.match(/\[data-glv-c="\d+"\]/g) ?? []))];
    for (let k = 0; k < 8 && wanted.length; k++) {
      const missing = (await page.evaluate(`(${JSON.stringify(wanted)}).filter(function (s) { return !document.querySelector(s); })`).catch(() => [])) as string[];
      if (!missing.length) break;
      await page.waitForTimeout(750);
      await page.evaluate(COMPONENTS_JS).catch(() => {});
    }
    let n = 0;
    // Round 8: what the test does on its own to get a tool ready (waits for the files, follows the
    // page's hint, ticks a confirm box) is a step of its own, with its picture.
    state.sub = async (text: string) => {
      n++;
      data.steps.push({ n, text, ok: true, ms: 0, url: page.url(), screenshot: await shoot(n) });
    };
    // Practice run (Juice Shop): a welcome pop-up covers the page and every click times out. A
    // visitor closes it first with its own button; a task about pop-ups themselves keeps it.
    if (!POPUP_KINDS.has(tc.kind)) {
      const before = (await page.evaluate(`(${CLOSE_DIALOG_JS})(${JSON.stringify(wanted)})`).catch(() => "")) as string;
      if (before && !before.startsWith("?") && !(await closePopup(page, wanted))) await state.sub(`Close the pop-up that covers the page ("${before.slice(0, 50)}") with its own button, as a visitor would`);
    }
    for (const step of tc.steps) {
      opts.signal?.throwIfAborted();
      const t0 = Date.now();
      let text = describeStep(step, files);
      let error: string | undefined;
      state.pressed = undefined;
      state.pressedStep = false;
      state.note = undefined;
      try {
        await doStep(page, context, step, files, data, tc, opts, state);
        await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
      } catch (e) {
        error = (e as Error).message.split("\n")[0].slice(0, 300);
        // Practice run (Juice Shop): a welcome pop-up that opens a moment after the page covers the
        // field, and the step times out. A visitor closes it and tries again; so does the test, once.
        if (!POPUP_KINDS.has(tc.kind) && /timeout|intercepts pointer events|not visible|stays inside a pop-up/i.test((e as Error).message)) {
          const open = (await page.evaluate(`(${CLOSE_DIALOG_JS})(${JSON.stringify(wanted)})`).catch(() => "")) as string;
          if (open && !open.startsWith("?") && !(await closePopup(page, wanted))) {
            await state.sub?.(`Close the pop-up that opened over the page ("${open.slice(0, 50)}") with its own button, and try again`);
            error = undefined;
            try {
              await doStep(page, context, step, files, data, tc, opts, state);
              await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
            } catch (e2) {
              error = (e2 as Error).message.split("\n")[0].slice(0, 300);
            }
          }
        }
      }
      // Round 10: the form right after Send (and the wait after it): each field's own message and the
      // banner, read again after every step until the page is reloaded or left.
      if (step.do === "click" && step.target === "@submit" && !error) {
        state.submitted = true;
        state.formScope ??= step.scope ?? "";
        state.formUrl ??= page.url();
      }
      if (step.do === "reload" || step.do === "back" || step.do === "open") state.submitted = false;
      if (state.submitted && state.formUrl && page.url().replace(/#.*$/, "") === state.formUrl.replace(/#.*$/, "")) {
        const now = (await page.evaluate(`${FORM_JS}(${JSON.stringify(state.formScope ?? "")})`).catch(() => undefined)) as FormState | undefined;
        if (now?.found) data.form = now;
      }
      n++;
      // What the page says after each step, kept as evidence (round 8).
      data.seen ??= [];
      for (const m of (await page.evaluate(MESSAGES_JS).catch(() => [])) as string[]) if (!data.seen.includes(m) && data.seen.length < 20) data.seen.push(m.slice(0, 300));
      if (state.note) text = `${text}: ${state.note}`;
      if (state.pressedStep) text = step.do === "download" ? "Save the file the tool gave back, and open it to check it" : text;
      else if (state.pressed) text = text.replace("the tool's main button (Convert / Start...)", `the tool's main button ("${state.pressed}")`).replace("the tool's main button and", `the tool's main button ("${state.pressed}") and`);
      const rec: StepRecord = { n, text, ok: !error, ms: Date.now() - t0, ...(error ? { error } : {}) };
      if (error) data.failedStep ??= n;
      rec.url = page.url();
      rec.screenshot = await shoot(n);
      data.steps.push(rec);
      if (!rec.ok) break;
      await page.waitForTimeout(pause);
    }
    data.messages = ((await page.evaluate(MESSAGES_JS).catch(() => [])) as string[]).slice(0, 12);
    for (let waited = 0; !data.messages.length && WAITS_FOR_MESSAGE.has(tc.kind) && waited < 5000; waited += 500) {
      await page.waitForTimeout(500);
      data.messages = ((await page.evaluate(MESSAGES_JS).catch(() => [])) as string[]).slice(0, 12);
    }
    data.controls = ((await page.evaluate(CONTROLS_JS).catch(() => undefined)) as RunData["controls"]) ?? undefined;
    data.finalUrl = page.url();
    data.finalText = ((await page.evaluate("document.body ? document.body.innerText : ''").catch(() => "")) as string).slice(0, 4000);
    try {
      const tree = await page.locator("body").ariaSnapshot({ timeout: 5000 });
      const treeName = `tool-ai-tester-${tc.id}-tree.txt`;
      await writeFile(path.join(caseDir, treeName), tree.slice(0, 60_000));
      data.tree = treeName;
    } catch {
      /* some pages have no readable tree */
    }
  } catch (e) {
    data.steps.push({ n: data.steps.length + 1, text: `Open ${tc.url}`, ok: false, ms: Date.now() - started, error: (e as Error).message.split("\n")[0] });
    data.failedStep ??= data.steps.length;
  } finally {
    await context.close().catch(() => {});
  }
  data.har = harName;
  data.ms = Date.now() - started;
  return data;
}

/** What the steps of one case share: the form of the last field filled, for its Send button. */
interface StepState {
  form?: Locator;
  /** Round 8: files added so far in this case (the tool's button waits for them to be read). */
  uploaded?: number;
  /** Round 8: records a step the test did on its own (with a picture). */
  sub?: (text: string) => Promise<void>;
  /** Round 8: the words on the main button that was pressed. */
  pressed?: string;
  /** Round 8: the press was recorded as its own step (before the wait for the file). */
  pressedStep?: boolean;
  /** Round 10: what the step did, said after its text ("filled 6 fields: ..."). */
  note?: string;
  /** Item 15: the email Verify step is running: its code requests are not the form's send (a made-up error or slow server leaves them alone). */
  verifying?: boolean;
  /** Round 10: Send was pressed: the form is read after each step until the page is reloaded or left. */
  submitted?: boolean;
  formScope?: string;
  formUrl?: string;
  /** Round 11 (A7): rows or items in the page's list before the search. */
  listBefore?: number;
  /** Round 11 (B12, B14): the bytes of the files added (to spot them in a send) and their total size. */
  uploadedBufs?: Buffer[];
  uploadedBytes?: number;
  uploadedSizes?: number[];
}

/** Round 11 (A7): rows of a table, items of a results list, or cards, whichever the page shows most of. */
const LIST_SIZE_JS = `(function () {
  function shown(el) { var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }
  var sets = ["table tbody tr", "[role=row]", "[role=listitem]", "main li, #content li, .results li, [class*=result] li", "[class*=result-item], [class*=search-result], .product, .card, .item, article"];
  var best = 0;
  sets.forEach(function (s) { try { var n = Array.prototype.filter.call(document.querySelectorAll(s), shown).length; if (n > best) best = n; } catch (e) {} });
  return best;
})()`;

async function doStep(page: Page, context: BrowserContext, a: Action, files: Record<string, string>, data: RunData, tc: TestCase, opts: RunOptions, state: StepState = {}): Promise<void> {
  const timeout = 15_000;
  switch (a.do) {
    case "open": {
      const to = new URL(a.url, page.url()).href;
      try {
        await page.goto(to, { waitUntil: "domcontentloaded", timeout: 45_000 });
      } catch (e) {
        // Round 11 (Lucky A2): a link that downloads a file is a download, not a page that failed.
        if (!/Download is starting/i.test((e as Error).message)) throw e;
        state.note = `the address downloads a file: ${downloadLine(await downloadInfo(context.request, to))}`;
      }
      return;
    }
    case "click": {
      if (NEVER_CLICK.test(a.target)) throw new Error(`Not clicked in safe mode: "${a.target}" would place an order, pay or delete`);
      if (a.target === "@menu") return openMenu(page);
      if (a.target === "@submit") return clickSubmit(page, state, a.scope, 8000, a.twice, data, { mailUrl: opts.mailUrl, canSend: opts.mode === "forms" || opts.mode === "test-copy" }, tc.steps.some((x) => x.do === "slow-server"));
      // Round 8: after files were added, wait like a person until the tool has read them and do
      // what its hint asks (choose a page...), then press the main button.
      if (a.target === "@action" && state.uploaded) {
        const ready = await getReady(page, { maxMs: tc.kind === "upload-wrong-type" ? 12_000 : 45_000, sub: state.sub, after: `${state.uploaded} file(s) were added` });
        if (ready.kind === "auto") throw new Error('Could not find "@action" on the page (no Convert, Merge, Remove... button)');
        state.pressed = ready.text;
      }
      const { locator, how } = await locate(page, a.target, "click");
      if (a.target === "@action" && how) state.pressed = how;
      const label = ((await locator.innerText({ timeout: 2000 }).catch(() => "")) || "").trim();
      if (NEVER_CLICK.test(label)) throw new Error(`Not clicked in safe mode: "${label}" would place an order, pay or delete`);
      // Like a person: a greyed-out button is not pressed. It waits for something to be chosen first.
      if (!(await locator.isEnabled({ timeout: 2000 }).catch(() => true))) throw new Error(`"${label || a.target}" is disabled until something is chosen first (for example a page or a file)`);
      await locator.click({ timeout });
      if (a.twice) await pressAgain(page, locator, data);
      return;
    }
    case "cart-quantity":
      data.cart = await cartQuantity(page, a.value);
      return;
    case "coupon":
      return applyCoupon(page, a.code);
    case "open-cart":
      return openCart(page);
    case "cart-remove": {
      // Round 11 (Lucky A6: the store journey): a cart with no Remove button is noted, not a failure.
      const rm = page
        .locator("button, a, [role=button], input[type=submit], input[type=button]")
        .filter({ hasText: /^\s*(remove|delete|×|✕|✖|x|remove item|remove from cart)\s*$/i })
        .or(page.locator('[aria-label*="remove" i], [title*="remove" i], [aria-label*="delete" i], a[href*="remove_item"], a[href*="remove-item"], .remove, .cart-remove'))
        .filter({ visible: true });
      if (!(await rm.count().catch(() => 0))) {
        state.note = "the cart has no Remove button, so removing was not tried";
        data.cartRemoved = "no-button";
        return;
      }
      const before = String(await page.evaluate(() => document.body.innerText).catch(() => ""));
      await rm.first().click({ timeout });
      await page.waitForTimeout(2000);
      const after = String(await page.evaluate(() => document.body.innerText).catch(() => ""));
      data.cartRemoved = after !== before ? "removed" : "unchanged";
      if (after === before) throw new Error("Pressing Remove changed nothing in the cart");
      state.note = "one product was removed from the cart";
      return;
    }
    case "fill-checkout": {
      const found = (await page
        .evaluate(`(function () {
          var fs = document.querySelectorAll("form");
          for (var i = 0; i < fs.length; i++) {
            var f = fs[i], r = f.getBoundingClientRect();
            if (r.width < 2 || f.querySelector("input[type=password]")) continue;
            var text = f.querySelectorAll("input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio])");
            if (text.length < 2) continue;
            var pay = Array.prototype.some.call(f.querySelectorAll("input, select"), function (x) { return /^cc-/.test(x.getAttribute("autocomplete") || "") || /card|cvv|cvc|expir|security code/i.test((x.name || "") + " " + (x.id || "") + " " + (x.getAttribute("placeholder") || "")); });
            if (pay) continue;
            f.setAttribute("data-glv-checkout", "1");
            return true;
          }
          return false;
        })()`)
        .catch(() => false)) as boolean;
      if (!found) return;
      const { report } = await fillForm(page, "[data-glv-checkout]", { email: "glv-test@example.com" });
      data.filled = report;
      state.note = fillNote(report);
      return;
    }
    case "shop-catalogue":
      data.catalogue = await shopCatalogue(page, a.check, state);
      return;
    case "keyboard-form":
      data.keyboard = await keyboardForm(page, a.scope, a.email ?? "glv-test@example.com");
      return;
    case "page-ok": {
      const status = (await page.evaluate("(performance.getEntriesByType('navigation')[0] || {}).responseStatus || 0").catch(() => 0)) as number;
      const head = ((await page.evaluate("(document.title || '') + ' ' + ((document.querySelector('h1') || {}).innerText || '')").catch(() => "")) as string).slice(0, 300);
      if (status >= 400) throw new Error(`${page.url()} answered with an error (HTTP ${status})`);
      if (/\b(404|page not found|not found|page (does not|doesn't) exist|nothing (was )?found here)\b/i.test(head)) throw new Error(`${page.url()} shows a "page not found" screen ("${head.trim().slice(0, 80)}")`);
      return;
    }
    case "phone":
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload({ waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
      await page.evaluate(COMPONENTS_JS).catch(() => {});
      return;
    case "fill": {
      if (a.target.startsWith("@field:")) {
        const field = await findField(page, a.target.slice(7) as FieldKind, a.scope);
        await field.fill(a.value, { timeout });
        state.form = field.locator("xpath=ancestor::form[1]");
        return;
      }
      const { locator } = await locate(page, a.target, "field");
      await locator.fill(a.value, { timeout });
      return;
    }
    case "fill-form": {
      const { form, report } = await fillForm(page, a.scope, { email: a.email, set: a.set });
      state.form = form;
      state.formScope = a.scope ?? "";
      state.formUrl = page.url();
      data.filled = report;
      state.note = fillNote(report);
      // Round 10 (Lucky: "Handle the email Verify step (use a test inbox)"): on a test copy with the
      // test mailbox on, the code is read from the mailbox and typed in before Send.
      // When the task changes the email on purpose (left empty, a wrong address), the code is not asked
      // for: the task is about that field, and the form's own message for it is what is judged.
      const emailUnderTest = report.changed.some((c) => c.kind === "email");
      if (form && opts.mailUrl && (opts.mode === "forms" || opts.mode === "test-copy") && !emailUnderTest) {
        const v = await verifyButton(form);
        if (v) await verifyEmail(page, form, v, opts.mailUrl, state);
      }
      return;
    }
    case "select": {
      const { locator } = await locate(page, a.target, "field");
      if (a.value === "@next") {
        // Round 11 (Lucky C1: "Cannot read properties of undefined (reading 'find')" was our own
        // crash, shown as a Medium bug): a string function in locator.evaluate returns undefined, and
        // a sort control is not always a <select>. A real function, a button or a custom list.
        const listText = async () => String(await page.evaluate(() => (document.body ? document.body.innerText.slice(0, 20_000) : "")).catch(() => ""));
        const before = await listText();
        const urlBefore = page.url();
        const tag = String(await locator.evaluate((el) => el.tagName).catch(() => ""));
        if (tag === "SELECT") {
          const values = (await locator.evaluate((s) => Array.from((s as HTMLSelectElement).options).map((o) => o.value)).catch(() => [])) ?? [];
          const now = await locator.inputValue().catch(() => "");
          const next = values.find((v) => v && v !== now);
          if (!next) throw new Error("Skip: the sort control has only one choice");
          await locator.selectOption(next, { timeout });
        } else {
          if (await locator.isDisabled().catch(() => false)) throw new Error("Skip: the sort control is greyed out (there is nothing in the list to sort yet)");
          await locator.click({ timeout });
          const options = page.locator("[role=option], [role=menuitemradio], [role=menuitem]").filter({ visible: true });
          const count = await options.count().catch(() => 0);
          for (let i = 0; i < count; i++) {
            const o = options.nth(i);
            if ((await o.getAttribute("aria-selected").catch(() => null)) === "true" || (await o.getAttribute("aria-checked").catch(() => null)) === "true") continue;
            await o.click({ timeout }).catch(() => {});
            break;
          }
        }
        await page.waitForTimeout(1500);
        data.sortChanged = (await listText()) !== before || page.url() !== urlBefore;
        state.note = data.sortChanged ? "the list changed" : "nothing on the page changed";
        return;
      }
      await locator.selectOption({ label: a.value }, { timeout }).catch(() => locator.selectOption(a.value, { timeout }));
      return;
    }
    case "hidden": {
      const shown = a.target === "@banner" ? Number(await page.evaluate(MARK_BANNER_JS).catch(() => 0)) : await page.locator(a.target).filter({ visible: true }).count().catch(() => 0);
      if (shown > 0) throw new Error(a.target === "@banner" ? "The cookie banner is still showing" : "It is still showing");
      return;
    }
    case "check": {
      const { locator } = await locate(page, a.target, "field");
      await locator.check({ timeout, force: true });
      return;
    }
    case "press":
      await page.keyboard.press(a.key);
      return;
    case "upload": {
      const paths = a.files.map((f) => files[f] ?? f);
      // Round 11 (B12, B14): what was added, to spot its bytes in a send and to time the tool by size.
      for (const p of paths) {
        const size = await stat(p).then((s) => s.size).catch(() => 0);
        state.uploadedBytes = (state.uploadedBytes ?? 0) + size;
        (state.uploadedSizes ??= []).push(size);
        if (size > 0 && size < 60_000_000) (state.uploadedBufs ??= []).push(await readFile(p));
      }
      // A file input (even a hidden one behind a drop zone) takes the files directly.
      const pick = () => {
        const own = isSelector(a.target) ? page.locator(a.target).first() : page.locator("input[type=file]").first();
        return own;
      };
      let input = pick();
      if (!(await input.count().catch(() => 0)) && isSelector(a.target)) input = page.locator("input[type=file]").first();
      if ((await input.count()) > 0 && ((await input.getAttribute("type").catch(() => "")) ?? "") === "file") {
        const multiple = Boolean(await input.evaluate((el: HTMLInputElement) => el.multiple).catch(() => true));
        if (multiple || paths.length < 2) await input.setInputFiles(await pickerFiles(paths), { timeout });
        else {
          // Round 8: a picker that takes one file at a time gets the files one by one, as a person adds them.
          for (const one of paths) {
            let again = pick();
            if (!(await again.count().catch(() => 0))) again = page.locator("input[type=file]").first();
            await again.setInputFiles(await pickerFiles(one), { timeout });
            await page.waitForTimeout(1200);
          }
          await state.sub?.(`Added the ${paths.length} files one at a time (the file picker takes one file at a time)`);
        }
        state.uploaded = (state.uploaded ?? 0) + paths.length;
        return;
      }
      // Else the button opens the file picker.
      const { locator } = await locate(page, a.target, "click");
      const chooser = page.waitForEvent("filechooser", { timeout });
      chooser.catch(() => {});
      await locator.click({ timeout });
      await (await chooser).setFiles(await pickerFiles(paths));
      state.uploaded = (state.uploaded ?? 0) + paths.length;
      return;
    }
    case "wait":
      if (a.text) await page.getByText(a.text, { exact: false }).first().waitFor({ state: "visible", timeout: a.ms ?? 30_000 });
      else await page.waitForTimeout(Math.min(a.ms ?? 1000, 60_000));
      return;
    case "see": {
      // Any copy of the text that a person can see: the first copy in the page is often a hidden one (the desktop menu on a phone).
      const ok = (await page.getByText(a.text, { exact: false }).filter({ visible: true }).count().catch(() => 0)) > 0;
      if (!ok) throw new Error(`The page does not show "${a.text}"`);
      return;
    }
    case "menu-has":
      await menuHas(page, a.text);
      return;
    case "not-see": {
      const shown = await page.getByText(a.text, { exact: false }).first().isVisible().catch(() => false);
      if (shown) throw new Error(`The page shows "${a.text}"`);
      return;
    }
    case "url-has":
      if (!page.url().includes(a.text)) throw new Error(`The address is ${page.url()}, without "${a.text}"`);
      return;
    case "screenshot":
      return;
    case "hostile-search": {
      // The box must be there first: a missing box is "Could not test", never a bug.
      await locate(page, a.target, "field");
      data.hostile = await hostileSearch(page, a.target, tc.url, data.pageErrors);
      const h = data.hostile;
      if (h.reflected) data.proof = "the server's own answer, fetched again without a browser, has the typed tag as real HTML (not shown as text)";
      else if (h.sqlConfirmed) data.proof = "a quote alone brought the database error back, and the same search without the quote did not";
      state.note = `${h.tries.filter((t) => t.typed).length} of ${h.tries.length} typed${h.tries.some((t) => t.crash || t.rawError || t.injected) ? `; problems with: ${h.tries.filter((t) => t.crash || t.rawError || t.injected).map((t) => t.label).join(", ")}` : "; no crash, raw error or HTML from the typed text"}`;
      return;
    }
    case "canvas-3d": {
      data.canvas = await canvasJourney(page, context, tc.url, data.consoleErrors, data.pageErrors);
      const c = data.canvas;
      state.note = c.found ? `${c.size}${c.webgl ? `, ${c.webgl}` : ""}${c.engine ? ` (${c.engine})` : ""}; drag: ${c.drag ?? "not done"}; wheel: ${c.wheel ?? "not done"}; keyboard: ${c.keyboard?.moved ? "moves it" : c.keyboard?.buttons.length ? `buttons (${c.keyboard.buttons.slice(0, 3).join(", ")})` : "no way found"}${c.fps ? `; about ${c.fps} frames per second on the test server` : ""}` : "no canvas of at least 300 x 200 on the page";
      return;
    }
    case "page-controls": {
      data.pageControls = await pageControls(page, data.pageErrors, data.stopped);
      const r = data.pageControls;
      state.note = `${r.tried.length} of ${r.total} controls pressed${r.tried.length ? `: ${r.tried.slice(0, 8).map((t) => `${t.label} (${t.effect})`).join(", ")}${r.tried.length > 8 ? "..." : ""}` : ""}`;
      return;
    }
    case "controls": {
      const rep = await tryControls(page, data.pageErrors);
      data.toolControls = { total: rep.total, tried: rep.tried, broke: rep.broke };
      state.note = `${rep.tried.length} of ${rep.total} controls pressed or changed${rep.tried.length ? `: ${rep.tried.slice(0, 8).join(", ")}${rep.tried.length > 8 ? "..." : ""}` : ""}${rep.notes.length ? `. ${rep.notes.slice(0, 3).join("; ")}` : ""}`;
      return;
    }
    case "keyboard-tool": {
      const paths = a.files.map((f) => files[f] ?? f);
      data.keyboardTool = await keyboardTool(page, paths);
      const k = data.keyboardTool;
      state.note = `${k.tabs} Tab presses; file picker ${k.reachedPicker ? "opened" : "not reached"}; main button ${k.reachedButton ? "reached" : "not reached"}${k.announced ? `; announced: "${k.announced.slice(0, 80)}"` : ""}${k.resultShown ? "; a result was given" : ""}`;
      return;
    }
    case "list-size": {
      const n = ((await page.evaluate(LIST_SIZE_JS).catch(() => 0)) as number) ?? 0;
      if (a.phase === "before") state.listBefore = n;
      else if ((state.listBefore ?? 0) >= 2 && n === 0) data.emptyList = `${state.listBefore} rows or items before, none after`;
      state.note = `${n} row${n === 1 ? "" : "s"} or item${n === 1 ? "" : "s"}`;
      return;
    }
    case "download":
      await download(page, context, a.target, a.expect ?? {}, data, tc, opts, state, a.twice);
      return;
    case "offline": {
      await context.setOffline(true);
      // Round 10 (Lucky: "Send with no internet passed without trying to send"): the sends of the
      // form's values that failed for want of a connection, as proof the form really tried.
      const marks = formMarks(tc);
      page.on("requestfailed", (r) => {
        if (["GET", "HEAD", "OPTIONS"].includes(r.method()) && r.resourceType() !== "document") return;
        if (isAdCall(r.url())) return;
        if (marks.length && r.resourceType() !== "document" && !isFormBody(r.postData(), marks)) return;
        data.tried ??= [];
        if (data.tried.length < 10) data.tried.push(`${r.method()} ${r.url().replace(/[?#].*$/, "").slice(0, 160)} (${r.failure()?.errorText ?? "failed"})`);
      });
      return;
    }
    case "online":
      await context.setOffline(false);
      return;
    case "slow-server":
      await context.route("**/*", async (route) => {
        const req = route.request();
        if (["GET", "HEAD", "OPTIONS"].includes(req.method()) || isInfraUrl(req.url()) || isAdCall(req.url()) || state.verifying) return route.fallback();
        // Round 10: in a form's case only the form's own send counts (not a status check the page makes).
        const marks = formMarks(tc);
        if (marks.length && !isFormBody(req.postData(), marks)) return route.fallback();
        // Every send is counted (a double-click that sends twice); only the site's own are slowed, unless asked.
        data.sends ??= [];
        if (data.sends.length < 50) data.sends.push(`${req.method()} ${req.url().replace(/[?#].*$/, "")}`);
        if (!a.any && !ownSite(req.url(), tc.url)) return route.fallback();
        data.slowed = true;
        // Round 9: a classic form sends the whole page (the browser shows its own loading sign).
        if (req.resourceType() === "document") data.docSend = true;
        await new Promise((ok) => setTimeout(ok, a.ms));
        return route.fallback().catch(() => {});
      });
      return;
    case "server-error": {
      let left = a.times ?? Infinity;
      await context.route("**/*", async (route) => {
        const req = route.request();
        if (["GET", "HEAD", "OPTIONS"].includes(req.method()) || isInfraUrl(req.url()) || state.verifying) return route.fallback();
        if (!ownSite(req.url(), tc.url) || left <= 0) return route.fallback();
        const marks = formMarks(tc);
        if (marks.length && !isFormBody(req.postData(), marks)) return route.fallback();
        left--;
        data.simulated = true;
        // A page the browser opens gets an error page; a call the page's script makes gets plain
        // words, as most servers send, so a page that shows the answer shows readable text.
        if (req.resourceType() === "document") return route.fulfill({ status: 500, contentType: "text/html", headers: { "x-glv-simulated": "1" }, body: "<!doctype html><title>500 Internal Server Error</title><h1>500 Internal Server Error</h1>" });
        return route.fulfill({ status: 500, contentType: "text/plain", headers: { "x-glv-simulated": "1" }, body: "Internal Server Error" });
      });
      return;
    }
    case "visible": {
      const { locator } = await locate(page, a.target, "click");
      if (!(await locator.isVisible({ timeout: 3000 }).catch(() => false))) throw new Error(`Could not find ${a.label ?? `"${a.target}"`} on the page`);
      return;
    }
    case "needs-login":
      await needsLogin(page, a.heading, data);
      return;
    case "if-field": {
      const kind = a.target.replace(/^@field:/, "") as FieldKind;
      if (!(await findField(page, kind, a.scope, 6000).catch(() => undefined))) throw new Error(`Skip: the form has no ${kind} field`);
      return;
    }
    case "fake-success":
      await context.route("**/*", async (route) => {
        const req = route.request();
        if (["GET", "HEAD", "OPTIONS"].includes(req.method()) || isInfraUrl(req.url()) || isAdCall(req.url()) || state.verifying) return route.fallback();
        if (!ownSite(req.url(), tc.url)) return route.fallback();
        const marks = formMarks(tc);
        if (marks.length && !isFormBody(req.postData(), marks)) return route.fallback();
        data.sends ??= [];
        if (data.sends.length < 50) data.sends.push(`${req.method()} ${req.url().replace(/[?#].*$/, "")}`);
        data.simulated = true;
        if (req.resourceType() === "document") {
          data.docSend = true;
          return route.fulfill({ status: 200, contentType: "text/html", headers: { "x-glv-simulated": "1" }, body: "<!doctype html><title>Thank you</title><h1>Thank you (a test answer made up in the browser)</h1>" });
        }
        return route.fulfill({ status: 200, contentType: "application/json", headers: { "x-glv-simulated": "1" }, body: '{"ok":true,"success":true,"message":"Thank you (a test answer)"}' });
      });
      return;
    case "reload":
    case "back": {
      const sent: string[] = [];
      // Only a send to an address the form already sent to counts as sent again (not the page's other calls).
      const before = new Set(data.sends ?? []);
      const marks = formMarks(tc);
      const on = (r: import("playwright").Request) => {
        // A page loaded again by the browser re-sends the form's body; the page's own status checks do not count.
        if (!["GET", "HEAD", "OPTIONS"].includes(r.method()) && !isInfraUrl(r.url()) && !isAdCall(r.url()) && (!marks.length || r.resourceType() === "document" || isFormBody(r.postData(), marks))) sent.push(`${r.method()} ${r.url().replace(/[?#].*$/, "")}`);
      };
      page.on("request", on);
      let error: string | undefined;
      try {
        if (a.do === "reload") await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
        else if (!(await page.goBack({ waitUntil: "domcontentloaded", timeout: 30_000 }))) error = "There was no page to go back to";
        await page.waitForTimeout(2000);
      } catch (e) {
        error = (e as Error).message.split("\n")[0].slice(0, 200);
      } finally {
        page.off("request", on);
      }
      data.resent = [...(data.resent ?? []), ...sent.filter((x) => before.has(x))];
      const status = (await page.evaluate("(performance.getEntriesByType('navigation')[0] || {}).responseStatus || 0").catch(() => 0)) as number;
      const text = ((await page.evaluate("document.body ? document.body.innerText : ''").catch(() => "")) as string).replace(/\s+/g, " ").slice(0, 800);
      data.afterNav = { url: page.url(), status, text, ...(error ? { error } : {}) };
      return;
    }
    case "other-tab-signout": {
      // Round 11 (Lucky C-B3): a person signs out in another tab and comes back to this one.
      const second = await context.newPage();
      try {
        await second.goto(page.url(), { waitUntil: "domcontentloaded", timeout: 45_000 });
        await second.waitForTimeout(1500);
        const out = /^\s*(log ?out|sign ?out|logout|signout)\s*$/i;
        let btn = second.getByRole("link", { name: out }).or(second.getByRole("button", { name: out })).or(second.getByRole("menuitem", { name: out })).filter({ visible: true }).first();
        if (!(await btn.isVisible().catch(() => false))) {
          // Often behind the account menu (the avatar or the user's name).
          const menu = second.locator('[aria-haspopup="menu"], [aria-haspopup="true"], [class*=avatar i], [class*=user-menu i], [class*=account i] button, [data-toggle=dropdown], [data-bs-toggle=dropdown]').filter({ visible: true }).first();
          if (await menu.isVisible().catch(() => false)) {
            await menu.click({ timeout: 5000 }).catch(() => {});
            await second.waitForTimeout(800);
          }
          btn = second.getByRole("link", { name: out }).or(second.getByRole("button", { name: out })).or(second.getByRole("menuitem", { name: out })).or(second.locator("a[href*=logout i], a[href*=signout i], a[href*=sign-out i], a[href*=log-out i]")).filter({ visible: true }).first();
        }
        if (!(await btn.isVisible().catch(() => false))) throw new Error("Could not find a Sign out button or link in the second tab");
        await btn.click({ timeout: 10_000 });
        await second.waitForTimeout(2500);
        state.note = `signed out in the second tab (it now shows ${second.url()})`;
      } finally {
        await second.close().catch(() => {});
      }
      await page.bringToFront().catch(() => {});
      return;
    }
    case "expire-session":
      await context.clearCookies();
      await page.evaluate("try { localStorage.clear(); sessionStorage.clear(); } catch (e) {}").catch(() => {});
      return;
    case "app-link": {
      const here = new URL(page.url());
      const links = page.locator("nav a[href], header a[href], aside a[href], [role=navigation] a[href], [class*=sidebar i] a[href], [class*=menu i] a[href]").filter({ visible: true });
      const n = Math.min(await links.count().catch(() => 0), 40);
      for (let i = 0; i < n; i++) {
        const l = links.nth(i);
        const href = (await l.getAttribute("href").catch(() => "")) ?? "";
        const words = ((await l.innerText({ timeout: 1000 }).catch(() => "")) || "").trim();
        if (!href || /^(mailto:|tel:|javascript:)/i.test(href) || NEVER_CLICK.test(words) || /log ?out|sign ?out|log off/i.test(`${words} ${href}`)) continue;
        let to: URL;
        try {
          to = new URL(href, here);
        } catch {
          continue;
        }
        if (to.origin !== here.origin || `${to.pathname}${to.hash}` === `${here.pathname}${here.hash}`) continue;
        await l.click({ timeout: 10_000 });
        await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => {});
        state.pressed = words || to.pathname;
        return;
      }
      throw new Error("Could not find a link inside the app to click (no menu links to another screen)");
    }
    case "watch-busy": {
      data.busy ??= [];
      const end = Date.now() + a.ms;
      while (Date.now() < end) {
        const sign = (await page
          .evaluate(`(function () {
            var b = document.querySelector("form button[type=submit], form input[type=submit], form button:not([type])");
            if (b && (b.disabled || b.getAttribute("aria-disabled") === "true")) return "the Send button turned grey (" + ((b.innerText || b.value || "").trim().slice(0, 30) || "disabled") + ")";
            if (b && /sending|submitting|please wait|loading|processing/i.test(b.innerText || b.value || "")) return '"' + (b.innerText || b.value).trim().slice(0, 40) + '"';
            var s = document.querySelector('[aria-busy="true"], [role="progressbar"], .spinner, .loader, [class*="spinner"]');
            if (s) { var r = s.getBoundingClientRect(); if (r.width > 1 && r.height > 1) return "a spinner"; }
            var t = (document.body ? document.body.innerText : "").match(/\\b(sending|submitting|please wait)\\b[^\\n]{0,30}/i);
            return t ? '"' + t[0].trim() + '"' : "";
          })()`)
          .catch(() => "")) as string;
        if (sign) {
          if (!data.busy.includes(sign)) data.busy.push(sign);
          return;
        }
        await page.waitForTimeout(300);
      }
      return;
    }
    case "if-required": {
      const kind = a.target.replace(/^@field:/, "") as FieldKind;
      const field = await findField(page, kind, a.scope, 6000).catch(() => undefined);
      if (!field) throw new Error(`Skip: the form has no ${kind} field`);
      // Round 8: a real function (a function written as text gave nothing, so every field looked optional).
      const required = (await field
        .evaluate((el: HTMLInputElement) => el.required || el.getAttribute("aria-required") === "true" || /\*|required/i.test(`${el.labels && el.labels[0] ? el.labels[0].innerText : ""} ${el.getAttribute("placeholder") || ""}`))
        .catch(() => false)) as boolean;
      if (!required) throw new Error(`Skip: the form does not mark the ${kind} field as required, so leaving it empty may be allowed`);
      return;
    }
  }
}

/**
 * Round 7: signed out, a signed-in page must ask for the sign-in: a sign-in form, a sign-in
 * address, 401 or 403. When it shows the signed-in page's heading instead, the raw page from the
 * server (no browser, no cookies) is read too: a second, different method.
 */
async function needsLogin(page: Page, heading: string | undefined, data: RunData): Promise<void> {
  const status = (await page.evaluate("(performance.getEntriesByType('navigation')[0] || {}).responseStatus || 0").catch(() => 0)) as number;
  if (status === 401 || status === 403) return;
  for (let i = 0; i < 6; i++) {
    if ((await page.locator('input[type="password"]').filter({ visible: true }).count().catch(() => 0)) > 0) return;
    try {
      const u = new URL(page.url());
      if (/log-?in|sign-?in|\/auth\b|\/session\b/i.test(`${u.pathname}${u.hash}`)) return;
    } catch {
      /* about:blank */
    }
    await page.waitForTimeout(500);
  }
  const text = ((await page.evaluate("document.body ? document.body.innerText : ''").catch(() => "")) as string).replace(/\s+/g, " ");
  const head = (heading ?? "").trim();
  if (head.length >= 3 && text.toLowerCase().includes(head.toLowerCase())) {
    const raw = await page.request.get(page.url(), { timeout: 15_000 }).catch(() => undefined);
    const body = raw ? await raw.text().catch(() => "") : "";
    if (raw && raw.status() === 200 && body.toLowerCase().includes(head.toLowerCase())) data.proof = `the raw page from the server (no browser, no sign-in) also has the signed-in heading "${head.slice(0, 60)}"`;
    throw new Error(`Signed out, ${page.url()} still shows the signed-in page ("${head.slice(0, 60)}") with no sign-in form`);
  }
  if (/\b(log ?in|sign ?in)\b/i.test(text.slice(0, 3000))) return;
  throw new Error(`Needs manual check: signed out, ${page.url()} shows neither a sign-in form nor the signed-in page's heading`);
}

/** Opens the phone menu: the menu button (☰), or nothing to do when the menu links already show. */
async function openMenu(page: Page): Promise<void> {
  const looks = "[aria-label*=menu i], [aria-controls*=menu i], [aria-controls*=nav i], [class*=hamburger i], [class*=menu-toggle i], [class*=nav-toggle i], [class*=navbar-toggler i], [id*=menu-toggle i]";
  const toggle = page.locator(`:is(button, [role=button], a, summary):is(${looks})`).filter({ visible: true });
  const n = await toggle.count().catch(() => 0);
  for (let i = 0; i < Math.min(n, 4); i++) {
    const t = toggle.nth(i);
    const box = await t.boundingBox().catch(() => null);
    // The menu button sits in the top part of the screen.
    if (!box || box.y > 300) continue;
    await t.click({ timeout: 10_000 });
    await waitStill(page);
    return;
  }
  const links = await page.locator("header nav a, nav a, [role=navigation] a").filter({ visible: true }).count().catch(() => 0);
  if (links >= 2) return;
  throw new Error("No menu button and no menu links can be seen on a phone");
}

/** Waits until the open menu (or the page) stops moving: menus slide or fade in. At most 2.5 s. */
export async function waitStill(page: Page, maxMs = 2500): Promise<void> {
  const SNAP = `(function () {
    var sel = "[role=dialog], [aria-modal=true], nav, [class*=drawer i], [class*=offcanvas i], [class*=off-canvas i], [class*=mobile-menu i], [class*=mobile-nav i], [class*=menu i][class*=open i], [class*=nav i][class*=open i], [class*=menu i][class*=active i]";
    var els = Array.prototype.slice.call(document.querySelectorAll(sel), 0, 40);
    return els.map(function (e) { var r = e.getBoundingClientRect(); var s = getComputedStyle(e); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), s.opacity, s.transform].join(","); }).join("|");
  })()`;
  let last = "";
  let same = 0;
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    await page.waitForTimeout(150);
    const now = String(await page.evaluate(SNAP).catch(() => ""));
    same = now === last ? same + 1 : 0;
    last = now;
    if (same >= 2) return;
  }
}

/**
 * Looks for a menu item in the open phone menu, the way a person would (Lucky, December 2026: the
 * menu opened and "Work" was in it, but the test said it was not): after the opening animation, in
 * any copy a person can see (drawer, overlay, the menu itself), ignoring case, and in the page's
 * accessibility tree. Throws "Needs manual check" when it is not seen.
 */
/**
 * Round 12 (Lucky 11: "'All demos 85' was not seen": the counts in menu labels change from day to
 * day): a menu label is matched by its words, ignoring numbers and count badges ("All demos 86",
 * "All demos (85)"). Pure, for tests.
 */
export function menuLabelPattern(text: string): RegExp {
  const words = text.replace(/\(?\b\d[\d,.]*\+?\)?/g, " ").replace(/[^\p{L}\p{N}&'’ -]+/gu, " ").trim().split(/\s+/).filter(Boolean);
  const use = words.length ? words : text.trim().split(/\s+/);
  const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(use.map(esc).join("[\\s\\d()·•|,+-]*"), "iu");
}

export async function menuHas(page: Page, text: string): Promise<void> {
  await waitStill(page);
  const re = menuLabelPattern(text);
  const seen = async () => {
    for (const l of [page.getByRole("link", { name: re }), page.getByRole("menuitem", { name: re }), page.getByRole("button", { name: re }), page.getByText(re)]) {
      if ((await l.filter({ visible: true }).count().catch(() => 0)) > 0) return true;
    }
    const tree = await page.locator("body").ariaSnapshot({ timeout: 5000 }).catch(() => "");
    return re.test(tree);
  };
  if (await seen()) return;
  // A slow menu: one more look after a moment.
  await page.waitForTimeout(1200);
  if (await seen()) return;
  throw new Error(`Needs manual check: the menu opened, but "${text.replace(/\s*\(?\b\d[\d,.]*\+?\)?\s*$/, "")}" was not seen in it`);
}

export type FieldKind = "name" | "email" | "message" | "phone" | "subject";

const FIELD_WORDS: Record<FieldKind, RegExp> = {
  name: /^(?!.*\b(user ?name|company|business|organi[sz]ation|last ?name|surname|sur-name)\b).*\b(full ?name|your name|first ?name|name)\b/i,
  email: /e-?mail/i,
  message: /message|enquiry|inquiry|comment|details|how can we help|tell us|requirement|question|description/i,
  phone: /phone|mobile|contact number|whatsapp|tel\b/i,
  subject: /subject|topic|regarding/i,
};
const FIELD_CSS: Record<FieldKind, string> = {
  name: "input[autocomplete=name], input[autocomplete=given-name], input[name*=name i]:not([name*=user i]):not([name*=company i]):not([name*=last i]), input[id*=name i]:not([id*=user i]):not([id*=company i]):not([id*=last i])",
  email: "input[type=email], input[name*=email i], input[id*=email i], input[autocomplete=email]",
  message: "textarea",
  phone: "input[type=tel], input[name*=phone i], input[name*=mobile i], input[autocomplete=tel]",
  subject: "input[name*=subject i], input[id*=subject i]",
};
/** Pop-up openers: a contact form that sits in a pop-up opens with one of these. */
const OPENS_FORM = /^(contact( us)?|get in touch|enquire( now)?|inquire( now)?|send (us )?a message|talk to (us|an expert)|request (a )?(quote|callback|call back)|get (a )?(quote|free quote))$/i;

/** A field a person could type in: visible, editable, and not a honeypot trap for bots. */
async function usable(l: Locator): Promise<boolean> {
  if (!(await l.isVisible().catch(() => false))) return false;
  if (!(await l.isEditable().catch(() => false))) return false;
  const trap = await l
    .evaluate((el) => {
      const e = el as HTMLElement;
      const r = e.getBoundingClientRect();
      return e.getAttribute("aria-hidden") === "true" || e.tabIndex < 0 || r.width < 4 || r.height < 4 || r.right < 0 || r.bottom < 0 || Boolean(e.closest("[aria-hidden=true]"));
    })
    .catch(() => false);
  return !trap;
}

async function firstUsable(list: Locator[]): Promise<Locator | undefined> {
  for (const l of list) {
    const n = Math.min(await l.count().catch(() => 0), 6);
    for (let i = 0; i < n; i++) if (await usable(l.nth(i))) return l.nth(i);
  }
  return undefined;
}

/**
 * Finds a form field by its label, placeholder, role and name (round 6, Lucky: "Contact form, name
 * field not found", though the form works): in the form when it is known, else on the page, in
 * every frame (forms embedded in an iframe), waiting for forms that load late, and opening a
 * pop-up form when its button is on the page. Scrolls the field into view. Throws "Could not find"
 * when there is none, which the report shows as "Could not test", never as a bug.
 */
export async function findField(page: Page, kind: FieldKind, scope?: string, waitMs = 10_000): Promise<Locator> {
  const re = FIELD_WORDS[kind];
  const lookIn = (root: Page | import("playwright").Frame | Locator): Locator[] => [
    root.getByLabel(re),
    root.getByPlaceholder(re),
    root.getByRole("textbox", { name: re }),
    root.locator(FIELD_CSS[kind]),
    ...(kind === "name" ? [root.locator("input[type=text], input:not([type])")] : []),
  ];
  const tryOnce = async (): Promise<Locator | undefined> => {
    if (scope) {
      const form = page.locator(scope).first();
      if ((await form.count().catch(() => 0)) > 0) {
        const hit = await firstUsable(lookIn(form));
        if (hit) return hit;
      }
    }
    for (const frame of page.frames()) {
      const root = frame === page.mainFrame() ? page : frame;
      const hit = await firstUsable(lookIn(root));
      if (hit) return hit;
    }
    return undefined;
  };
  const end = Date.now() + waitMs;
  let opened = false;
  for (;;) {
    const hit = await tryOnce();
    if (hit) {
      await hit.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
      return hit;
    }
    // A form in a pop-up: press the button that opens it, once.
    if (!opened) {
      opened = true;
      const opener = page.locator("button, a, [role=button]").filter({ hasText: OPENS_FORM }).filter({ visible: true }).first();
      if ((await opener.count().catch(() => 0)) > 0 && !/^(mailto|tel):/i.test((await opener.getAttribute("href").catch(() => "")) ?? "")) {
        const before = page.url();
        await opener.click({ timeout: 5000 }).catch(() => {});
        await waitStill(page);
        // It went to another page instead of opening a pop-up: that page may have the form.
        if (page.url() !== before) await page.waitForLoadState("domcontentloaded").catch(() => {});
        continue;
      }
    }
    if (Date.now() > end) break;
    await page.waitForTimeout(500);
  }
  throw new Error(`Could not find the ${kind} field (looked by label, placeholder, role and name, in pop-ups and frames, for ${Math.round(waitMs / 1000)} s)`);
}

/** Presses the Send button of the form the last field was typed in (or of the given form). */
/** Round 8: a second press 0.12 s after the first, like a double-click. A button the page turned off (or took away) is not pressed. */
async function pressAgain(page: Page, locator: Locator, data?: RunData): Promise<void> {
  await page.waitForTimeout(120);
  if (!(await locator.isVisible().catch(() => false))) {
    if (data) data.second = "the button was gone after the first press, so it could not be pressed again";
    return;
  }
  if (!(await locator.isEnabled({ timeout: 300 }).catch(() => false))) {
    if (data) data.second = "the button turned off after the first press, so the second press did nothing";
    return;
  }
  const done = await locator.click({ timeout: 1500, force: true, noWaitAfter: true }).then(() => true).catch(() => false);
  if (data) data.second = done ? "the button was still on and took the second press" : "the second press did not reach the button";
}

const QTY = 'input[type=number], input[name*="qty" i], input[name*="quantity" i], input[aria-label*="quantity" i], input[id*="qty" i], input[id*="quantity" i]';
const NEGATIVE_MONEY = /(?:[-\u2212]\s?(?:₹|rs\.?|inr|\$|€|£)\s?\d)|(?:(?:₹|rs\.?|inr|\$|€|£)\s?[-\u2212]\s?\d)/i;

/**
 * Round 8 (Lucky: business-logic tests for shops): types a quantity into the cart's first quantity
 * box and updates the cart (its Update button, else Enter and leaving the box). Returns what the box
 * holds afterwards, whether the browser thinks it is valid, and any negative amount on the page.
 */
async function cartQuantity(page: Page, value: string): Promise<{ value: string; valid: boolean; negative: string | null }> {
  const box = page.locator(QTY).filter({ visible: true }).first();
  if (!(await box.isVisible({ timeout: 5000 }).catch(() => false))) throw new Error("Skip: the cart has no quantity box to type in");
  await box.fill(value, { timeout: 5000 });
  const update = page.getByRole("button", { name: /update (cart|basket|bag)|^update$|recalculate/i }).or(page.locator('input[type=submit][value*="update" i], [name="update_cart"]')).filter({ visible: true }).first();
  if (await update.isVisible().catch(() => false)) await update.click({ timeout: 5000, force: true }).catch(() => {});
  else {
    await box.press("Enter").catch(() => {});
    await box.press("Tab").catch(() => {});
  }
  await page.waitForTimeout(2500);
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  const after = page.locator(QTY).filter({ visible: true }).first();
  const now = (await after.inputValue({ timeout: 2000 }).catch(() => "")) as string;
  const valid = (await after.evaluate((el: HTMLInputElement) => el.checkValidity()).catch(() => true)) as boolean;
  const text = (await page.locator("body").innerText({ timeout: 3000 }).catch(() => "")) as string;
  const neg = NEGATIVE_MONEY.exec(text);
  return { value: now, valid, negative: neg ? text.slice(Math.max(0, neg.index - 30), neg.index + 20).replace(/\s+/g, " ").trim() : null };
}

/** Practice-site run (Sauce Demo's cart is /cart.html, opened by an icon): the cart by its link, else /cart. */
async function openCart(page: Page): Promise<void> {
  const link = page
    .locator('a[href*="cart" i]:not([href*="add" i]), [data-test*="cart-link" i], [class*="cart_link" i], [class*="cart-link" i], [class*="cartlink" i], a[aria-label*="cart" i], button[aria-label*="cart" i]')
    .filter({ visible: true })
    .filter({ hasNotText: /add to|remove/i })
    .first();
  if (await link.count().catch(() => 0)) {
    const before = page.url();
    await link.click({ timeout: 5000 }).catch(() => {});
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(800);
    if (page.url() !== before) return;
  }
  await page.goto(new URL("/cart", page.url()).href, { waitUntil: "domcontentloaded", timeout: 45_000 });
}

/** Marks each product of the list (at most 8): its card, its add button and the link that opens it, with its name and picture. */
const SHOP_JS = `(function () {
  function shown(el) { if (!el) return false; var r = el.getBoundingClientRect(); var s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none"; }
  function txt(el) { return ((el && (el.innerText || el.value || el.getAttribute("aria-label"))) || "").replace(/\\s+/g, " ").trim(); }
  var ADD = /^(add to (cart|bag|basket)|add)$/i, BTN = "button, a, [role=button], input[type=submit]";
  function adds(el) { return Array.prototype.filter.call(el.querySelectorAll(BTN), function (x) { return ADD.test(txt(x)) || /^remove$/i.test(txt(x)); }).length; }
  var all = Array.prototype.filter.call(document.querySelectorAll(BTN), function (b) { return shown(b) && ADD.test(txt(b)); });
  var out = [];
  for (var i = 0; i < all.length && out.length < 8; i++) {
    var b = all[i], card = b;
    while (card.parentElement && card.parentElement !== document.body && adds(card.parentElement) <= 1) card = card.parentElement;
    if (card === b) continue;
    var nameEl = card.querySelector("[class*=name i], [class*=title i], h2, h3, h4, [itemprop=name]");
    var name = txt(nameEl);
    if (!name) { var ls = card.querySelectorAll("a"); for (var k = 0; k < ls.length && !name; k++) if (!ADD.test(txt(ls[k]))) name = txt(ls[k]); }
    var open = nameEl ? (nameEl.closest("a") || nameEl.querySelector("a") || nameEl) : null;
    if (!open) { var im = card.querySelector("a img"); open = im ? im.closest("a") : null; }
    var img = card.querySelector("img");
    var n = out.length;
    card.setAttribute("data-glv-shop-card", String(n));
    b.setAttribute("data-glv-shop-add", String(n));
    if (open) open.setAttribute("data-glv-shop-open", String(n));
    out.push({ i: n, name: name.slice(0, 80), img: img ? (img.currentSrc || img.src || "") : "", imgOk: img ? img.complete && img.naturalWidth > 0 : true, open: !!open });
  }
  return out;
})()`;

/** The number on the cart icon (0 when there is none). */
const CART_COUNT_JS = `(function () {
  var el = document.querySelector('[class*=cart i] [class*=badge i], [class*=cart_badge i], [class*=cart-badge i], [class*=cart-count i], [class*=cart_count i], [class*=cartcount i], [data-test*=cart-badge i], .cart-contents-count, [class*=basket i] [class*=count i], [class*=cart i] [class*=count i]');
  var t = el ? el.innerText : "";
  var m = /\\d+/.exec(t || "");
  return m ? Number(m[0]) : 0;
})()`;

type ShopItem = { i: number; name: string; img: string; imgOk: boolean; open: boolean };

/** Practice-site run (Sauce Demo, problem_user): checks every product of the list, not only the first. Throws "Found: ..." for a problem it saw. */
async function shopCatalogue(page: Page, check: "pictures" | "add-remove" | "open-each", state: StepState): Promise<string> {
  const listUrl = page.url();
  const mark = async () => ((await page.evaluate(SHOP_JS).catch(() => [])) ?? []) as ShopItem[];
  const items = await mark();
  if (items.length < 3) throw new Error(`Skip: the page lists only ${items.length} product${items.length === 1 ? "" : "s"} with an Add to cart button, too few to compare`);
  const file = (u: string) => decodeURIComponent((u.split(/[?#]/)[0].split("/").pop() ?? u).slice(0, 80));
  if (check === "pictures") {
    const withPic = items.filter((x) => x.img);
    if (withPic.length < 3) throw new Error("Skip: fewer than 3 products have a picture");
    const by = new Map<string, string[]>();
    for (const x of withPic) by.set(x.img, [...(by.get(x.img) ?? []), x.name]);
    const [src, names] = [...by.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    if (names.length === withPic.length) throw new Error(`Found: all ${names.length} products show the same picture (${file(src)}), so none shows its own photo: ${names.slice(0, 4).join(", ")}${names.length > 4 ? "..." : ""}.`);
    if (names.length >= 3) throw new Error(`Found: ${names.length} different products share one picture (${file(src)}): ${names.slice(0, 4).join(", ")}.`);
    const broken = withPic.filter((x) => !x.imgOk);
    if (broken.length) throw new Error(`Found: ${broken.length} product picture${broken.length === 1 ? " does" : "s do"} not load: ${broken.map((x) => x.name).slice(0, 4).join(", ")}.`);
    return `Each of the ${withPic.length} products has its own picture, and every picture loaded.`;
  }
  if (check === "add-remove") {
    const count = async () => ((await page.evaluate(CART_COUNT_JS).catch(() => 0)) ?? 0) as number;
    // The card shows a Remove button (the card's text runs words together: "Red MugRemove").
    const removeBtn = (i: number) => page.locator(`[data-glv-shop-card="${i}"]`).locator("button, a, [role=button], input[type=button], input[type=submit]").filter({ hasText: /^\s*remove\s*$/i });
    const showsRemove = async (i: number) => (await removeBtn(i).count().catch(() => 0)) > 0;
    const addDead: string[] = [];
    const removeDead: string[] = [];
    const added: ShopItem[] = [];
    for (const x of items) {
      const before = await count();
      await page.locator(`[data-glv-shop-add="${x.i}"]`).click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(700);
      if (page.url() !== listUrl) {
        await page.goto(listUrl, { waitUntil: "domcontentloaded" }).catch(() => {});
        await mark();
        continue;
      }
      const after = await count();
      if (after > before || (await showsRemove(x.i))) added.push(x);
      else addDead.push(x.name);
    }
    if (addDead.length) await state.sub?.(`Add to cart did nothing for ${addDead.length} product${addDead.length === 1 ? "" : "s"} (no change to the cart count or the button)`);
    for (const x of added) {
      const before = await count();
      const rm = removeBtn(x.i).first();
      if (!(await rm.count().catch(() => 0))) continue;
      await rm.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(700);
      const after = await count();
      if (!(after < before || !(await showsRemove(x.i)))) removeDead.push(x.name);
    }
    const bad = [addDead.length ? `Add to cart does nothing for ${addDead.join(", ")}` : "", removeDead.length ? `Remove does nothing for ${removeDead.join(", ")} once ${removeDead.length === 1 ? "it is" : "they are"} in the cart` : ""].filter(Boolean);
    if (bad.length) throw new Error(`Found: ${bad.join("; ")}. Checked ${items.length} products one by one: the cart count and the button did not change.`);
    return `Each of the ${items.length} products went into the cart (the count went up) and came out again with Remove.`;
  }
  // open-each
  const wrong: string[] = [];
  let checked = 0;
  for (const x of items) {
    if (!x.name || !x.open) continue;
    await page.locator(`[data-glv-shop-open="${x.i}"]`).first().click({ timeout: 5000 }).catch(() => {});
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(1200);
    if (page.url() === listUrl) continue;
    checked++;
    const seen = ((await page.evaluate("(document.title || '') + '\\n' + (document.body ? document.body.innerText : '')").catch(() => "")) as string).replace(/\s+/g, " ");
    const want = x.name.replace(/(\.\.\.|…)$/, "").slice(0, 30).toLowerCase();
    if (!seen.toLowerCase().includes(want)) {
      const head = ((await page.evaluate("(function () { var h = document.querySelector('h1, h2, [class*=details_name i], [class*=product i][class*=name i], [class*=product i][class*=title i]'); return h ? h.innerText : ''; })()").catch(() => "")) as string).replace(/\s+/g, " ").trim().slice(0, 80);
      const nf = /not found|no longer available|does not exist|404/i.exec(seen)?.[0];
      wrong.push(`"${x.name}" opened ${nf ? `"${head || nf}" (a not-found page)` : head ? `"${head}"` : "a page without that product"} (${new URL(page.url()).pathname}${new URL(page.url()).search})`);
      if (wrong.length === 1) await state.sub?.(`Open "${x.name}" from the list: the page shows ${head ? `"${head}"` : "another product"}`);
    }
    await page.goBack({ waitUntil: "domcontentloaded" }).catch(() => {});
    if (page.url() !== listUrl) await page.goto(listUrl, { waitUntil: "domcontentloaded" }).catch(() => {});
    await page.waitForTimeout(500);
    await mark();
  }
  if (checked < 2) throw new Error("Skip: the product names do not open their own pages here");
  // A product that opens a not-found page is the worst case: name it first, whatever its place in the list.
  const notFound = wrong.filter((w) => w.includes("(a not-found page)"));
  const shown = [...notFound, ...wrong.filter((w) => !notFound.includes(w))].slice(0, 4);
  if (wrong.length) throw new Error(`Found: ${wrong.length} of ${checked} products open the wrong page${notFound.length ? ` (${notFound.length} open${notFound.length === 1 ? "s" : ""} a not-found page)` : ""}: ${shown.join("; ")}.`);
  return `Each of the ${checked} products opened its own page.`;
}

/** Round 8: types a coupon code in the cart and applies it, opening a "Have a coupon?" link first when the box is hidden. */
async function applyCoupon(page: Page, code: string): Promise<void> {
  const BOX = 'input[name*="coupon" i], input[id*="coupon" i], input[placeholder*="coupon" i], input[name*="promo" i], input[placeholder*="promo" i], input[placeholder*="discount code" i], input[aria-label*="coupon" i]';
  let box = page.locator(BOX).filter({ visible: true }).first();
  if (!(await box.isVisible({ timeout: 3000 }).catch(() => false))) {
    const open = page.getByText(/have a (coupon|promo|discount)|enter (a |your )?(coupon|promo|discount) code|add (a )?(coupon|promo|discount)/i).filter({ visible: true }).first();
    if (await open.isVisible().catch(() => false)) await open.click({ timeout: 5000 }).catch(() => {});
    box = page.locator(BOX).filter({ visible: true }).first();
    if (!(await box.isVisible({ timeout: 3000 }).catch(() => false))) throw new Error("Skip: the cart has no coupon box");
  }
  await box.fill(code, { timeout: 5000 });
  const apply = page.getByRole("button", { name: /apply|redeem|use (the )?code/i }).or(page.locator('input[type=submit][value*="apply" i], [name="apply_coupon"]')).filter({ visible: true }).first();
  if (await apply.isVisible().catch(() => false)) await apply.click({ timeout: 5000 });
  else await box.press("Enter");
  await page.waitForTimeout(3000);
}

async function clickSubmit(page: Page, state: StepState, scope?: string, waitMs = 8000, twice = false, data?: RunData, verify?: { mailUrl?: string; canSend: boolean }, noWait = false): Promise<void> {
  // The form the last field was typed in, the form the explorer found, or (a form that loads late,
  // or was drawn again) the visible form with a message box or an email field.
  const end = Date.now() + waitMs;
  for (;;) {
    const forms = [
      state.form,
      scope ? page.locator(scope).first() : undefined,
      page.locator("form").filter({ has: page.locator("textarea, input[type=email]") }).filter({ visible: true }).first(),
    ].filter((x): x is Locator => Boolean(x));
    for (const form of forms) {
      if (!(await form.count().catch(() => 0))) continue;
      // Round 9 (Lucky: "Handle the email Verify button (use a test inbox), or report Could not test
      // (email verification needed)"): a form whose Send waits for the email to be verified.
      const v = await verifyButton(form);
      if (v && !(await firstUsableButton(form))) {
        // Item 15: with the test mailbox on, a task that leaves the email empty or wrong on purpose can
        // never be sent on this form (that email cannot be verified, so Send stays greyed out). It is
        // not possible here, which is not a bug and not a "could not test" for the whole form.
        const address = (await form.locator("input[type=email], input[name*=mail i]").first().inputValue({ timeout: 2000 }).catch(() => "")).trim();
        if (verify?.mailUrl && verify.canSend && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address))
          throw new Error(`Skip: on this form Send stays greyed out until the email is verified with a code, and this task leaves the email ${address ? `as "${address}"` : "empty"}, which cannot be verified, so it can never be sent. Check by hand that Verify refuses it`);
        if (!verify?.mailUrl || !verify.canSend)
          throw new Error(
            `Needs manual check: Could not test (email verification needed). The form has a "Verify" button by the email field and its Send button stays greyed out until the email is verified with a code. ${verify?.mailUrl ? 'Turn on "Send forms" for a test copy' : "Turn on the test mailbox for a test copy"} so the test can read the code, or check the form by hand`,
          );
        await verifyEmail(page, form, v, verify.mailUrl, state);
        continue;
      }
      const btn = await firstUsableButton(form);
      if (btn) {
        await btn.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
        // A slow server holds a classic form's new page: the press does not wait for it (round 9).
        await btn.click({ timeout: 15_000, ...(twice || noWait ? { noWaitAfter: true } : {}) });
        if (twice) await pressAgain(page, btn, data);
        return;
      }
    }
    if (Date.now() > end) break;
    await page.waitForTimeout(500);
  }
  // Practice run (Juice Shop's feedback form): the button is there but greyed out, because the form
  // still wants something the test could not give (a CAPTCHA answer, a star rating).
  const grey = scope ? await page.locator(scope).first().locator("button[type=submit][disabled], button[type=submit][aria-disabled=true], input[type=submit][disabled]").count().catch(() => 0) : 0;
  if (grey) throw new Error("Could not press the form's Send button: it stays greyed out, so the form still wants something the test could not give (for example a CAPTCHA answer or a rating)");
  throw new Error("Could not find the form's Send button");
}

/** Buttons inside a form that are not its Send button (round 9: the email "Verify" button came first). */
export const NOT_SEND = /^(verify( (email|e-mail|it))?|send (otp|code|verification( code)?)|get (otp|code)|resend( code| otp)?|show( password)?|hide( password)?|×|✕|x|close|remove|clear|reset|cancel|back|previous|upload|add files?|browse|choose files?)$/i;

async function firstUsableButton(form: Locator, allowDisabled = false): Promise<Locator | undefined> {
  const list = form.locator("button[type=submit], input[type=submit], button:not([type]), [role=button], button");
  const n = Math.min(await list.count().catch(() => 0), 10);
  const usable: { b: Locator; submit: boolean; sendy: boolean }[] = [];
  for (let i = 0; i < n; i++) {
    const b = list.nth(i);
    if (!(await b.isVisible().catch(() => false))) continue;
    if (!allowDisabled && !(await b.isEnabled().catch(() => false))) continue;
    const words = ((await b.innerText({ timeout: 1000 }).catch(() => "")) || (await b.getAttribute("value").catch(() => "")) || (await b.getAttribute("aria-label").catch(() => "")) || "").replace(/\s+/g, " ").trim();
    if (NOT_SEND.test(words)) continue;
    const type = ((await b.getAttribute("type").catch(() => "")) || "").toLowerCase();
    usable.push({ b, submit: type === "submit", sendy: /send|submit|book|request|enquir|inquir|contact|subscribe|sign ?up|register|get (a )?(quote|call|consultation|started)|continue|next|choose a time|schedule/i.test(words) });
  }
  return (usable.find((u) => u.submit) ?? usable.find((u) => u.sendy) ?? usable[0])?.b;
}

/** Presses Verify, reads the code from the test mailbox and types it in (round 9; test copies only). */
async function verifyEmail(page: Page, form: Locator, button: Locator, mailUrl: string, state: StepState): Promise<void> {
  const email = form.locator("input[type=email], input[name*=mail i]").first();
  const address = (await email.inputValue({ timeout: 2000 }).catch(() => "")).trim();
  if (!address) throw new Error("Needs manual check: Could not test (email verification needed): the email field is empty, so there is nowhere to send the code");
  const since = Date.now() - 2000;
  state.verifying = true;
  try {
    await sendAndType(page, button, mailUrl, address, since, state);
  } finally {
    state.verifying = false;
  }
}

async function sendAndType(page: Page, button: Locator, mailUrl: string, address: string, since: number, state: StepState): Promise<void> {
  await button.click({ timeout: 8000 });
  await state.sub?.(`Press "Verify" by the email field (a code goes to ${address} in the test mailbox)`);
  const mail = await newEmail(mailUrl, address, since, 60_000);
  const code = mail && /\b(\d{4,8})\b/.exec(`${mail.subject}\n${mail.text}`)?.[1];
  if (!code) throw new Error(`Needs manual check: Could not test (email verification needed): no code reached the test mailbox for ${address} in 60 seconds`);
  const otp = page.locator('input[autocomplete="one-time-code"], input[name*=otp i], input[name*=code i], input[inputmode=numeric][maxlength]').filter({ visible: true });
  const n = await otp.count().catch(() => 0);
  if (!n) throw new Error(`Needs manual check: Could not test (email verification needed): the code ${code} arrived, but the test found no box to type it into`);
  if (n === 1) await otp.first().fill(code);
  else for (let i = 0; i < Math.min(n, 8); i++) await otp.nth(i).fill(code[i] ?? "").catch(() => {});
  // The button that checks the code. Not the "Verify" button pressed above: on many forms pressing
  // it again only sends a new code (practice run: the code box had its own "Confirm" button).
  const sent = await button.elementHandle().catch(() => null);
  const confirms = page.locator("button, [role=button]").filter({ hasText: /^\s*(verify( code| email)?|confirm( code)?|submit code|check code|ok|continue)\s*$/i }).filter({ visible: true });
  let pressed = false;
  for (let i = 0; i < Math.min(await confirms.count().catch(() => 0), 6) && !pressed; i++) {
    const c = confirms.nth(i);
    if (sent && (await c.evaluate((el, v) => el === v, sent).catch(() => false))) continue;
    pressed = await c.click({ timeout: 5000 }).then(() => true, () => false);
  }
  // No separate button: the same button often turns into "Confirm" or checks the code itself; else Enter.
  if (!pressed && /confirm|check|submit/i.test(await button.innerText({ timeout: 1000 }).catch(() => ""))) pressed = await button.click({ timeout: 5000 }).then(() => true, () => false);
  if (!pressed) await otp.last().press("Enter").catch(() => {});
  await page.waitForTimeout(1500);
  await state.sub?.(`Type the code ${code} from the email`);
}

/** A "Verify" button by the email field of a form (round 9), or undefined. */
async function verifyButton(form: Locator): Promise<Locator | undefined> {
  const list = form.locator("button, [role=button], a, input[type=button]").filter({ hasText: /^\s*(verify( email| e-mail)?|send (otp|code|verification code)|get (otp|code))\s*$/i });
  const n = Math.min(await list.count().catch(() => 0), 3);
  for (let i = 0; i < n; i++) if (await list.nth(i).isVisible().catch(() => false)) return list.nth(i);
  return undefined;
}

/** What a visitor can use on the screen at the end of a case (round 6, for booking panels). */
const CONTROLS_JS = `(function () {
  function shown(el) { var r = el.getBoundingClientRect(); var s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none"; }
  var dt = 0;
  var fields = document.querySelectorAll("input, select");
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i]; if (!shown(f)) continue;
    var t = (f.getAttribute("type") || "").toLowerCase();
    var words = ((f.getAttribute("name") || "") + " " + (f.getAttribute("placeholder") || "") + " " + (f.getAttribute("aria-label") || "") + " " + (f.id || "") + " " + ((f.labels && f.labels[0] && f.labels[0].innerText) || "")).toLowerCase();
    if (/^(date|time|datetime-local)$/.test(t) || /\\b(date|time|slot|day)\\b/.test(words)) dt++;
  }
  var cal = !!Array.prototype.slice.call(document.querySelectorAll("[role=grid], [class*=calendar i], [class*=datepicker i], [class*=date-picker i], [class*=timeslot i], [class*=time-slot i]")).filter(shown).length;
  var frame = "";
  var frames = document.querySelectorAll("iframe[src]");
  for (var j = 0; j < frames.length; j++) { var src = frames[j].getAttribute("src") || ""; if (shown(frames[j]) && /calendly|cal\\.com|hubspot\\.com\\/meetings|youcanbook|tidycal|zcal|calendar\\.google|zoho\\.com\\/bookings|setmore|acuity/i.test(src)) { frame = src.slice(0, 200); break; } }
  // Round 9 (Lucky: "Book a meeting" is a 2-step wizard, 1 Contact then 2 Schedule, with Google Meet,
  // Zoom or Calendly, name, email with a Verify button, phone, and a "Choose a time" button).
  var dialogs = Array.prototype.slice.call(document.querySelectorAll("[role=dialog], [aria-modal=true], dialog[open], .modal.show, .modal.open, .modal.is-open, [class*=drawer i][class*=open i], [class*=popup i][class*=open i], [class*=offcanvas i].show")).filter(shown);
  function onScreen(el) { var r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }
  var kinds = {};
  for (var k = 0; k < fields.length; k++) {
    var g = fields[k]; if (!shown(g)) continue;
    var inPanel = dialogs.some(function (d) { return d.contains(g); });
    if (!inPanel && !onScreen(g)) continue;
    var gt = (g.getAttribute("type") || "").toLowerCase();
    var gw = ((g.getAttribute("name") || "") + " " + (g.getAttribute("placeholder") || "") + " " + (g.getAttribute("autocomplete") || "") + " " + (g.id || "") + " " + ((g.labels && g.labels[0] && g.labels[0].innerText) || "")).toLowerCase();
    if (gt === "email" || /e-?mail/.test(gw)) kinds.email = 1;
    else if (gt === "tel" || /phone|mobile|whatsapp|\\btel\\b/.test(gw)) kinds.phone = 1;
    else if (/\\bname\\b|full.?name|first.?name|your name/.test(gw)) kinds.name = 1;
  }
  var text = (document.body ? document.body.innerText : "").slice(0, 20000);
  var wiz = "";
  var m = /\\b(1|one)\\s*[.):-]?\\s*(contact|details|your details|about you|info)\\b[\\s\\S]{0,60}?\\b(2|two)\\s*[.):-]?\\s*(schedule|time|date|slot|pick a time|book)\\b/i.exec(text) || /\\bstep\\s*1\\s*(of|\\/)\\s*\\d\\b/i.exec(text);
  if (m) wiz = m[0].replace(/\\s+/g, " ").slice(0, 60);
  else if (document.querySelector("[aria-current=step], [class*=stepper i], [class*=wizard i], [class*=steps i] [class*=active i]")) wiz = "a step-by-step form";
  var types = [];
  [["Google Meet", /google meet/i], ["Zoom", /\\bzoom\\b/i], ["Calendly", /calendly/i], ["Microsoft Teams", /microsoft teams|\\bms teams\\b/i], ["Phone call", /phone call|call me/i], ["WhatsApp call", /whatsapp (video )?call/i]].forEach(function (t) { if (t[1].test(text)) types.push(t[0]); });
  var tb = "";
  var buttons = document.querySelectorAll("button, a, [role=button], input[type=submit], input[type=button]");
  for (var b = 0; b < buttons.length; b++) { var w = (buttons[b].innerText || buttons[b].value || "").trim(); if (shown(buttons[b]) && /^(choose|pick|select|see|view|find) (a |your )?(time|date|slot|day)|available times|^(next|continue)[: ]+(schedule|choose a time|pick a time)/i.test(w)) { tb = w.slice(0, 40); break; } }
  return { dateTime: dt, calendar: cal, bookingFrame: frame, contact: Object.keys(kinds), wizard: wiz, meetingTypes: types, timeButton: tb, dialog: dialogs.length > 0 };
})()`;

const DOWNLOAD_WORDS = /download|save|get (your )?(file|pdf)|export/i;

/** Whether an address is on the site under test (its own server, not another service). */
function ownSite(url: string, site: string): boolean {
  try {
    return registrableDomain(new URL(url).hostname) === registrableDomain(new URL(site).hostname);
  } catch {
    return false;
  }
}

async function download(page: Page, context: BrowserContext, target: string, expect: OutputExpectation, data: RunData, tc: TestCase, opts: RunOptions, state: StepState = {}, twice = false): Promise<void> {
  const timeout = 90_000;
  const t0 = Date.now();
  data.during ??= [];
  data.busy ??= [];
  const waitOpts: Parameters<typeof pressAndWait>[3] = { timeout, during: data.during, busy: data.busy, onDownloadButton: (t: string) => state.sub?.(`Wait for the result: a "${t}" button appeared`) ?? Promise.resolve() };
  let got: Got = {};
  if (target === "@action" || target === "@retry") {
    // Round 8: a "Try again" button after an error, else the main button again.
    if (target === "@retry") {
      const again = page.getByRole("button", { name: /try again|retry/i }).or(page.getByRole("link", { name: /try again|retry/i })).filter({ visible: true }).first();
      if (await again.isVisible().catch(() => false)) {
        state.pressed = ((await again.innerText().catch(() => "")) || "Try again").trim().slice(0, 40);
        await state.sub?.(`Press "${state.pressed}"`);
        state.pressedStep = true;
        got = await pressAndWait(page, context, () => again.click({ timeout: 15_000 }), waitOpts);
      }
    }
    if (!got.download && !got.url && !got.bytes && !state.pressed) {
      // Round 8: like a person, wait until the files are read and do what the page asks first.
      const ready = state.uploaded ? await getReady(page, { maxMs: 45_000, sub: state.sub, after: `${state.uploaded} file(s) were added`, stopOnError: tc.kind === "upload-edge" || tc.kind === "upload-wrong-type" }) : await mainButton(page).then((m) => (m ? (m.disabled ? Promise.reject(new Error(`The "${m.text}" button is disabled (not enabled until a file is chosen)`)) : { kind: "button" as const, text: m.text }) : { kind: "auto" as const }));
      if (ready.kind === "button") {
        state.pressed = ready.text;
        // The press is its own step, so the steps read in order: press, wait for the result, save it.
        await state.sub?.(twice ? `Press the tool's main button ("${ready.text}") twice quickly, like a double-click` : `Press the tool's main button ("${ready.text}")`);
        state.pressedStep = true;
        const main = page.locator('[data-glv-main="1"]').first();
        got = await pressAndWait(
          page,
          context,
          async () => {
            await main.click({ timeout: 15_000, ...(twice ? { noWaitAfter: true } : {}) });
            if (twice) await pressAgain(page, main, data);
          },
          waitOpts,
        );
      } else got = await pressAndWait(page, context, async () => {}, { ...waitOpts, timeout: 30_000 });
    }
  } else if (target) {
    got = await pressAndWait(
      page,
      context,
      async () => {
        const { locator } = await locate(page, target, "click");
        await locator.click({ timeout: 15_000 });
      },
      waitOpts,
    );
  } else {
    got = await pressAndWait(page, context, async () => {}, { ...waitOpts, timeout: 20_000 });
  }
  // Converted, but the file waits behind a "Download" button the wait did not see (a late one).
  if (!got.download && !got.url && !got.bytes) {
    const btn = page.getByRole("link", { name: DOWNLOAD_WORDS }).or(page.getByRole("button", { name: DOWNLOAD_WORDS })).or(page.locator("a[download]")).filter({ visible: true }).first();
    if (await btn.isVisible().catch(() => false)) got = await catchDownload(page, context, () => btn.click({ timeout: 15_000 }), 60_000);
  }
  const prefix = `tool-ai-tester-${tc.id}-out${data.downloads + 1}`;
  let saved: string | undefined;
  let name = "output";
  if (got.download) {
    name = got.download.suggestedFilename() || "output";
    const ext = path.extname(name).replace(/[^.\w]/g, "") || "";
    saved = path.join(opts.artifactsDir, `${prefix}${ext}`);
    await got.download.saveAs(saved);
  } else if (got.bytes) {
    saved = path.join(opts.artifactsDir, `${prefix}.bin`);
    await writeFile(saved, got.bytes);
    name = "file opened in a new tab";
  } else if (got.url && !got.url.startsWith("blob:")) {
    const res = await context.request.get(got.url, { timeout: 60_000 });
    const ext = path.extname(new URL(got.url).pathname).replace(/[^.\w]/g, "");
    saved = path.join(opts.artifactsDir, `${prefix}${ext}`);
    await writeFile(saved, await res.body());
    name = path.basename(new URL(got.url).pathname);
  }
  if (!saved) {
    const said = data.during.length ? ` While it waited the page showed: "${data.during.slice(-3).join(" | ").slice(0, 200)}".` : " The page showed no message.";
    if (waitOpts.gaveUp) throw new Error(`No file came back: after ${state.pressed ? `pressing "${state.pressed}"` : "the files were added"}, ${waitOpts.gaveUp}.${said}`);
    throw new Error(`No file came back: nothing downloaded and no Download button appeared within ${Math.round(timeout / 1000)} s after ${state.pressed ? `pressing "${state.pressed}"` : "the files were added"}.${said}`);
  }
  data.downloads++;
  // Round 11 (Lucky B14): how long from the press to the file, for the size that went in.
  const took = Date.now() - t0;
  const check = await checkOutput(saved, expect, opts.artifactsDir, prefix);
  check.name = name;
  data.outputs.push(check);
  data.timing = { ms: took, inBytes: state.uploadedBytes ?? 0, outBytes: check.bytes };
}
