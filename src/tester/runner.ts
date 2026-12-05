import { mkdir, writeFile } from "node:fs/promises";
import { isInfraUrl, passChallenge } from "../infra-noise.js";
import { TOAST_WATCH } from "../runner/verify-login.js";
import path from "node:path";
import type { Browser, BrowserContext, Download, Locator, Page } from "playwright";
import { healLocator } from "../runner/heal.js";
import { COMPONENTS_JS } from "./discover.js";
import { checkOutput } from "./outputs.js";
import { registrableDomain } from "../agents/web/domain.js";
import { guard, NEVER_CLICK, type WriteMode } from "./safety.js";
import type { Action, OutputCheck, OutputExpectation, StepRecord, TestCase } from "./types.js";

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
  controls?: { dateTime: number; calendar: boolean; bookingFrame: string };
  /** Round 7: what a second, different method saw (the raw page from the server, with no browser). */
  proof?: string;
  /** Round 7: the case made up a server error in the browser ("server-error"): those 500s are not the site's. */
  simulated?: boolean;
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

const MESSAGES_JS = `(function () {
  var out = [];
  var sel = "[role=alert], [role=status], [aria-live], .error, .errors, .alert, .toast, .notification, .message, .invalid-feedback, .help-block, .field-error, [class*=error i], [class*=success i], [class*=warning i]";
  var els = document.querySelectorAll(sel);
  for (var i = 0; i < els.length && out.length < 12; i++) {
    var r = els[i].getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    var t = (els[i].innerText || "").replace(/\\s+/g, " ").trim();
    if (t && t.length < 300 && out.indexOf(t) < 0) out.push(t);
  }
  var bad = document.querySelectorAll("input:invalid, textarea:invalid, select:invalid");
  for (var j = 0; j < bad.length && j < 6; j++) { if (bad[j].validationMessage) out.push((bad[j].name || bad[j].type) + ": " + bad[j].validationMessage); }
  // Round 7: short messages (toasts) that appeared and went away before the test looked.
  var gone = window.__glvToasts || [];
  for (var k = 0; k < gone.length && out.length < 16; k++) if (out.indexOf(gone[k]) < 0) out.push(gone[k]);
  return out;
})()`;

/** Cases whose result is a message: the test waits up to 5 s for one, toasts included (Round 7, Lucky). */
const WAITS_FOR_MESSAGE = new Set(["login-wrong-password", "signup-validation", "contact-validation", "forgot-password", "newsletter", "upload-wrong-type", "upload-nothing", "form-combos", "form-offline", "form-server-error"]);

/** Buttons that start the tool's work. */
const ACTION_WORDS = /convert|create|make|merge|combine|compress|generate|start|process|upload|submit|resize|split|export|go\b|run|transform|save as/i;
const ACCEPT_WORDS = /accept|agree|allow|got it|^ok|okay|i understand|continue/i;
export const BANNER = "[id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [aria-label*=cookie i], #onetrust-banner-sdk, #CybotCookiebotDialog, .cky-consent-container";

const isSelector = (t: string) => /^(css=|xpath=|\/\/|#|\.|\[|[a-z]+\[|[a-z]+[#.][\w-])/i.test(t) || /^(input|button|a|form|select|textarea)(\[|$)/i.test(t);

/** Finds what a step points at, the way a person would: by role and name, label, placeholder, text; then the closest match. */
export async function locate(page: Page, target: string, kind: "click" | "field"): Promise<{ locator: Locator; how?: string }> {
  if (target === "@action" || target === "@accept") {
    const scope = target === "@accept" ? page.locator(BANNER).filter({ visible: true }).first() : page.locator("body");
    const re = target === "@accept" ? ACCEPT_WORDS : ACTION_WORDS;
    const l = scope.locator("button, [role=button], input[type=submit], input[type=button], a.btn, a.button, a[class*=btn]").filter({ hasText: re }).filter({ visible: true });
    const byValue = scope.locator("input[type=submit], input[type=button]").filter({ visible: true });
    if ((await l.count().catch(() => 0)) > 0) {
      const first = l.first();
      if (target === "@action" && !(await first.isEnabled().catch(() => true))) throw new Error("The button is disabled (not enabled until a file is chosen)");
      return { locator: first };
    }
    for (let i = 0; i < Math.min(await byValue.count().catch(() => 0), 5); i++) {
      const v = (await byValue.nth(i).getAttribute("value")) ?? "";
      if (re.test(v)) return { locator: byValue.nth(i) };
    }
    throw new Error(`Could not find "${target}" on the page`);
  }
  if (isSelector(target)) return { locator: page.locator(target.replace(/^css=/, "")).first() };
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
      return a.target === "@action" ? "Press the tool's main button (Convert / Start...)" : a.target === "@accept" ? "Press Accept on the cookie banner" : a.target === "@menu" ? "Open the menu (the menu button on a phone)" : a.target === "@submit" ? "Press the form's Send button" : a.label ? `Click ${a.label}` : `Click "${a.target}"`;
    case "fill":
      return a.target.startsWith("@field:") ? `Type "${a.value}" into the ${a.target.slice(7)} field` : `Type "${a.value}" into "${a.target}"`;
    case "select":
      return `Choose "${a.value}" in "${a.target}"`;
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
      return a.target === "@action" ? "Press the tool's main button and save the file it gives back" : a.target ? `Click "${a.target}" and save the file` : "Save the file the site gives";
    case "screenshot":
      return `Take a picture${a.label ? `: ${a.label}` : ""}`;
    case "page-ok":
      return "Check the page opened without an error";
    case "phone":
      return "Switch to a phone-sized screen (390 x 844)";
    case "offline":
      return "Cut the internet connection (as on a train or in a lift)";
    case "online":
      return "Turn the internet connection back on";
    case "server-error":
      return 'Make the site\'s server answer "500 server error" from now on (made up in the test browser: nothing reaches the site)';
    case "visible":
      return `Check ${a.label ?? `"${a.target}"`} shows`;
    case "needs-login":
      return "Check the page asks to sign in (signed out, it must not show the signed-in page)";
    case "if-required":
      return `Check the form marks the ${a.target.replace(/^@field:/, "")} field as required`;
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
  const g = await guard(context, opts.mode);
  await context.addInitScript(TOAST_WATCH).catch(() => {});
  const data: RunData = {
    steps: [],
    outputs: [],
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    stopped: g.stopped,
    tracking: [],
    messages: [],
    downloads: 0,
    finalUrl: tc.url,
    finalText: "",
    ms: 0,
  };
  const page = await context.newPage();
  page.on("console", (m) => {
    if (m.type() === "error" && data.consoleErrors.length < 30 && !isInfraUrl(m.location().url ?? "")) data.consoleErrors.push(m.text().slice(0, 300));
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
  const shoot = async (n: number) => {
    const name = `tool-ai-tester-${tc.id}-s${n}.jpg`;
    await page.screenshot({ path: path.join(caseDir, name), type: "jpeg", quality: 60 }).catch(() => {});
    return name;
  };

  try {
    await page.goto(tc.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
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
    for (const step of tc.steps) {
      opts.signal?.throwIfAborted();
      n++;
      const t0 = Date.now();
      const rec: StepRecord = { n, text: describeStep(step, files), ok: true, ms: 0 };
      try {
        await doStep(page, context, step, files, data, tc, opts, state);
        await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
      } catch (e) {
        rec.ok = false;
        rec.error = (e as Error).message.split("\n")[0].slice(0, 300);
        data.failedStep ??= n;
      }
      rec.ms = Date.now() - t0;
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
}

async function doStep(page: Page, context: BrowserContext, a: Action, files: Record<string, string>, data: RunData, tc: TestCase, opts: RunOptions, state: StepState = {}): Promise<void> {
  const timeout = 15_000;
  switch (a.do) {
    case "open":
      await page.goto(new URL(a.url, page.url()).href, { waitUntil: "domcontentloaded", timeout: 45_000 });
      return;
    case "click": {
      if (NEVER_CLICK.test(a.target)) throw new Error(`Not clicked in safe mode: "${a.target}" would place an order, pay or delete`);
      if (a.target === "@menu") return openMenu(page);
      if (a.target === "@submit") return clickSubmit(page, state, a.scope);
      const { locator } = await locate(page, a.target, "click");
      const label = ((await locator.innerText({ timeout: 2000 }).catch(() => "")) || "").trim();
      if (NEVER_CLICK.test(label)) throw new Error(`Not clicked in safe mode: "${label}" would place an order, pay or delete`);
      // Like a person: a greyed-out button is not pressed. It waits for something to be chosen first.
      if (!(await locator.isEnabled({ timeout: 2000 }).catch(() => true))) throw new Error(`"${label || a.target}" is disabled until something is chosen first (for example a page or a file)`);
      await locator.click({ timeout });
      return;
    }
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
    case "select": {
      const { locator } = await locate(page, a.target, "field");
      if (a.value === "@next") {
        const values = (await locator.evaluate("(s) => Array.from(s.options || []).map((o) => o.value)").catch(() => [])) as string[];
        const now = await locator.inputValue().catch(() => "");
        const next = values.find((v) => v && v !== now);
        if (!next) throw new Error("The sort control has only one choice");
        await locator.selectOption(next, { timeout });
        return;
      }
      await locator.selectOption({ label: a.value }, { timeout }).catch(() => locator.selectOption(a.value, { timeout }));
      return;
    }
    case "hidden": {
      const sel = a.target === "@banner" ? BANNER : a.target;
      const shown = await page.locator(sel).filter({ visible: true }).count().catch(() => 0);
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
      // A file input (even a hidden one behind a drop zone) takes the files directly.
      const input = isSelector(a.target) ? page.locator(a.target).first() : page.locator("input[type=file]").first();
      if ((await input.count()) > 0 && ((await input.getAttribute("type").catch(() => "")) ?? "") === "file") {
        await input.setInputFiles(paths, { timeout });
        return;
      }
      // Else the button opens the file picker.
      const { locator } = await locate(page, a.target, "click");
      const chooser = page.waitForEvent("filechooser", { timeout });
      chooser.catch(() => {});
      await locator.click({ timeout });
      await (await chooser).setFiles(paths);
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
    case "download":
      await download(page, context, a.target, a.expect ?? {}, data, tc, opts);
      return;
    case "offline":
      await context.setOffline(true);
      return;
    case "online":
      await context.setOffline(false);
      return;
    case "server-error":
      await context.route("**/*", async (route) => {
        const req = route.request();
        if (["GET", "HEAD", "OPTIONS"].includes(req.method()) || isInfraUrl(req.url())) return route.fallback();
        let own = false;
        try {
          own = registrableDomain(new URL(req.url()).hostname) === registrableDomain(new URL(tc.url).hostname);
        } catch {
          own = false;
        }
        if (!own) return route.fallback();
        data.simulated = true;
        // A page the browser opens gets an error page; a call the page's script makes gets plain
        // words, as most servers send, so a page that shows the answer shows readable text.
        if (req.resourceType() === "document") return route.fulfill({ status: 500, contentType: "text/html", headers: { "x-glv-simulated": "1" }, body: "<!doctype html><title>500 Internal Server Error</title><h1>500 Internal Server Error</h1>" });
        return route.fulfill({ status: 500, contentType: "text/plain", headers: { "x-glv-simulated": "1" }, body: "Internal Server Error" });
      });
      return;
    case "visible": {
      const { locator } = await locate(page, a.target, "click");
      if (!(await locator.isVisible({ timeout: 3000 }).catch(() => false))) throw new Error(`Could not find ${a.label ?? `"${a.target}"`} on the page`);
      return;
    }
    case "needs-login":
      await needsLogin(page, a.heading, data);
      return;
    case "if-required": {
      const kind = a.target.replace(/^@field:/, "") as FieldKind;
      const field = await findField(page, kind, a.scope, 6000).catch(() => undefined);
      if (!field) throw new Error(`Skip: the form has no ${kind} field`);
      const required = (await field
        .evaluate(`(function (el) {
          if (el.required || el.getAttribute("aria-required") === "true") return true;
          var l = (el.labels && el.labels[0] ? el.labels[0].innerText : "") + " " + (el.getAttribute("placeholder") || "");
          return /\*|required/i.test(l);
        })`)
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
export async function menuHas(page: Page, text: string): Promise<void> {
  await waitStill(page);
  const words = text.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const re = new RegExp(words, "i");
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
  throw new Error(`Needs manual check: the menu opened, but "${text}" was not seen in it`);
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
async function clickSubmit(page: Page, state: StepState, scope?: string, waitMs = 8000): Promise<void> {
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
      const btn = await firstUsableButton(form);
      if (btn) {
        await btn.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
        await btn.click({ timeout: 15_000 });
        return;
      }
    }
    if (Date.now() > end) break;
    await page.waitForTimeout(500);
  }
  throw new Error("Could not find the form's Send button");
}

async function firstUsableButton(form: Locator): Promise<Locator | undefined> {
  const list = form.locator("button[type=submit], input[type=submit], button:not([type]), [role=button], button");
  const n = Math.min(await list.count().catch(() => 0), 6);
  for (let i = 0; i < n; i++) {
    const b = list.nth(i);
    if ((await b.isVisible().catch(() => false)) && (await b.isEnabled().catch(() => false))) return b;
  }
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
  return { dateTime: dt, calendar: cal, bookingFrame: frame };
})()`;

const DOWNLOAD_WORDS = /download|save|get (your )?(file|pdf)|export/i;

async function download(page: Page, context: BrowserContext, target: string, expect: OutputExpectation, data: RunData, tc: TestCase, opts: RunOptions): Promise<void> {
  const timeout = 90_000;
  const click = async (t: string) => {
    const { locator } = await locate(page, t, "click");
    await locator.click({ timeout: 15_000 });
  };
  let got: { download?: Download; url?: string } = {};
  if (target === "@action") {
    const action = await locate(page, "@action", "click").catch((e: Error) => (/disabled/.test(e.message) ? Promise.reject(e) : null));
    got = action ? await catchDownload(page, context, () => action.locator.click({ timeout: 15_000 }), 45_000) : await catchDownload(page, context, async () => {}, 20_000);
  } else got = target ? await catchDownload(page, context, () => click(target), timeout) : await catchDownload(page, context, async () => {}, 20_000);
  // Converted, but the file waits behind a "Download" button.
  if (!got.download && !got.url) {
    const btn = page.getByRole("link", { name: DOWNLOAD_WORDS }).or(page.getByRole("button", { name: DOWNLOAD_WORDS })).or(page.locator("a[download]")).filter({ visible: true }).first();
    await btn.waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
    if (await btn.isVisible().catch(() => false)) got = await catchDownload(page, context, () => btn.click({ timeout: 15_000 }), timeout);
  }
  const prefix = `tool-ai-tester-${tc.id}-out${data.downloads + 1}`;
  let saved: string | undefined;
  let name = "output";
  if (got.download) {
    name = got.download.suggestedFilename() || "output";
    const ext = path.extname(name).replace(/[^.\w]/g, "") || "";
    saved = path.join(opts.artifactsDir, `${prefix}${ext}`);
    await got.download.saveAs(saved);
  } else if (got.url && !got.url.startsWith("blob:")) {
    const res = await context.request.get(got.url, { timeout: 60_000 });
    const ext = path.extname(new URL(got.url).pathname).replace(/[^.\w]/g, "");
    saved = path.join(opts.artifactsDir, `${prefix}${ext}`);
    await writeFile(saved, await res.body());
    name = path.basename(new URL(got.url).pathname);
  }
  if (!saved) throw new Error("No file came back: nothing downloaded after the conversion (waited 90 s)");
  data.downloads++;
  const check = await checkOutput(saved, expect, opts.artifactsDir, prefix);
  check.name = name;
  data.outputs.push(check);
}
