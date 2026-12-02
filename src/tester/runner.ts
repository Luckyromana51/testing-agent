import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Browser, BrowserContext, Download, Locator, Page } from "playwright";
import { healLocator } from "../runner/heal.js";
import { COMPONENTS_JS } from "./discover.js";
import { checkOutput } from "./outputs.js";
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
  return out;
})()`;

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
      return a.target === "@action" ? "Press the tool's main button (Convert / Start...)" : a.target === "@accept" ? "Press Accept on the cookie banner" : a.target === "@menu" ? "Open the menu (the menu button on a phone)" : a.label ? `Click ${a.label}` : `Click "${a.target}"`;
    case "fill":
      return `Type "${a.value}" into "${a.target}"`;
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
    if (m.type() === "error" && data.consoleErrors.length < 30) data.consoleErrors.push(m.text().slice(0, 300));
  });
  page.on("pageerror", (e) => {
    if (data.pageErrors.length < 20) data.pageErrors.push(e.message.slice(0, 300));
  });
  context.on("response", (r) => {
    if (r.status() >= 400 && data.failedRequests.length < 40) data.failedRequests.push(`${r.status()} ${r.request().method()} ${r.url().slice(0, 200)}`);
  });
  context.on("request", (r) => {
    const ev = trackingEvent(r.url());
    if (ev && data.tracking.length < 60) data.tracking.push(ev);
  });
  const files = opts.files ?? {};
  const pause = opts.pause ?? 400;
  const shoot = async (n: number) => {
    const name = `tool-ai-tester-${tc.id}-s${n}.jpg`;
    await page.screenshot({ path: path.join(caseDir, name), type: "jpeg", quality: 60 }).catch(() => {});
    return name;
  };

  try {
    await page.goto(tc.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
    // The explorer's marks (data-glv-c) are put on again, in the same order, in this fresh browser.
    await page.waitForTimeout(600);
    await page.evaluate(COMPONENTS_JS).catch(() => {});
    let n = 0;
    for (const step of tc.steps) {
      opts.signal?.throwIfAborted();
      n++;
      const t0 = Date.now();
      const rec: StepRecord = { n, text: describeStep(step, files), ok: true, ms: 0 };
      try {
        await doStep(page, context, step, files, data, tc, opts);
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

async function doStep(page: Page, context: BrowserContext, a: Action, files: Record<string, string>, data: RunData, tc: TestCase, opts: RunOptions): Promise<void> {
  const timeout = 15_000;
  switch (a.do) {
    case "open":
      await page.goto(new URL(a.url, page.url()).href, { waitUntil: "domcontentloaded", timeout: 45_000 });
      return;
    case "click": {
      if (NEVER_CLICK.test(a.target)) throw new Error(`Not clicked in safe mode: "${a.target}" would place an order, pay or delete`);
      if (a.target === "@menu") return openMenu(page);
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
      const ok = await page.getByText(a.text, { exact: false }).first().isVisible().catch(() => false);
      if (!ok) throw new Error(`The page does not show "${a.text}"`);
      return;
    }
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
  }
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
    return;
  }
  const links = await page.locator("header nav a, nav a, [role=navigation] a").filter({ visible: true }).count().catch(() => 0);
  if (links >= 2) return;
  throw new Error("No menu button and no menu links can be seen on a phone");
}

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
