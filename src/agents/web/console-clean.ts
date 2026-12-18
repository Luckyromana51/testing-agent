import { templateOf } from "../../history.js";
import { chromium, type BrowserContext } from "playwright";
import { isInfraUrl } from "../../infra-noise.js";
import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding } from "../../types.js";
import type { PageSignals, SiteAgent } from "../types.js";
import { cspFindings, cspParts, HARMLESS_CONSOLE } from "./signals.js";

/*
 * Round 9 (Lucky: "Console and CSP errors are not reported. Chrome shows 5 errors and 3 issues on the
 * home page, for example 'Connecting to https://snofje0za8n8.cloud.run/events?cee=no violates the
 * Content Security Policy directive connect-src'"). Why the test missed them: many sites load their
 * tags (Google Tag Manager, ads and chat scripts) only after the visitor accepts the cookie banner,
 * and the test never accepted it. So the home page is opened once more in a fresh browser with none
 * of the test's own helpers (no blocking rules, no scripts of ours, a normal Chrome), first as a new
 * visitor, then after pressing "Accept" on the cookie banner, the way a person does in Chrome.
 * The first load also checks the main test: an error the main test saw on that page but a clean load
 * does not show may come from the test itself (see `reconcileConsole`).
 */

/** A normal Chrome, without the test's own name in it. */
export const CLEAN_CHROME_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

const ACCEPT_JS = `(function () {
  var b = Array.from(document.querySelectorAll("button, a, [role=button], input[type=button], input[type=submit]")).find(function (x) {
    var t = (x.innerText || x.value || x.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim();
    var r = x.getBoundingClientRect();
    if (x.tagName === "A" && x.getAttribute("href") && !/^(#|javascript:)/i.test(x.getAttribute("href"))) return false;
    return r.width > 0 && r.height > 0 && /^(accept( all)?( cookies)?|allow( all)?( cookies)?|i agree|agree|got it|ok(ay)?|i accept|yes,? i agree|accept and continue)$/i.test(t);
  });
  if (b) { b.click(); return (b.innerText || b.value || "").trim().slice(0, 40); }
  return "";
})()`;

/** The test machine's own network trouble, not the site's error. */
const MACHINE_NETWORK = /ERR_(TUNNEL_CONNECTION_FAILED|PROXY_|INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|CONNECTION_(RESET|REFUSED|CLOSED|TIMED_OUT))/i;

type Msg = PageSignals["consoleErrors"][number];

/**
 * Round 11 (Lucky C7): one line for the report on the clean-Chrome console check, errors or none:
 * "Console and CSP, checked in a clean Chrome after accepting the cookie banner ("Accept all"): 2
 * errors, 1 CSP block. First: ...". Pure, for tests.
 */
export function consoleLine(c: { url: string; before: string[]; after: string[]; accepted: string }): string {
  const all = [...c.before, ...c.after];
  const csp = all.filter((t) => /content security policy|violates the following|refused to (load|connect|execute|frame)/i.test(t));
  const errors = all.length - csp.length;
  const when = c.accepted ? `after accepting the cookie banner ("${c.accepted}") and reloading` : "as a new visitor (no cookie banner to accept)";
  if (!all.length) return `Console and CSP, checked in a clean Chrome on ${c.url} ${when}: no errors and no CSP blocks.`;
  const first = all[0].replace(/\s+/g, " ").slice(0, 220);
  return `Console and CSP, checked in a clean Chrome on ${c.url} ${when}: ${errors} error${errors === 1 ? "" : "s"}, ${csp.length} CSP block${csp.length === 1 ? "" : "s"} (each is a bug card with its page, message, blocked address and directive). First: ${first}`;
}

/** A console message as a key that ignores numbers and ids that change from load to load. Pure, for tests. */
export const messageKey = (t: string) => t.replace(/\s+/g, " ").replace(/\d+/g, "#").trim().slice(0, 140).toLowerCase();

/** The console messages a finding of the JavaScript errors check holds, from its evidence. Pure, for tests. */
export function messagesOf(f: Pick<Finding, "rule" | "evidence">): string[] {
  const lines = (f.evidence ?? "").split("\n");
  if (f.rule === "csp-violation") return lines.map((l) => /^\d+\. Console message: (.+)$/.exec(l)?.[1]).filter(Boolean) as string[];
  return lines.map((l) => l.replace(/ \(from [^)]+\)$/, "")).filter(Boolean);
}

/**
 * Round 9 (Lucky: "Check that our own helpers do not add errors by loading the page once without
 * them"): JavaScript errors the main test saw on the start page, compared with the clean load. Seen
 * again on the clean load: confirmed. Not seen: a person checks Chrome's Console before it counts.
 * Returns how many went to "Needs manual check".
 */
export function reconcileConsole(
  findings: Finding[],
  clean: { url: string; before: string[]; after: string[]; beforeCsp?: Msg[] },
  toManual: (f: Finding, why: string, steps: string[]) => void,
): { moved: number; added: Finding[] } {
  const keys = new Set([...clean.before, ...clean.after].map(messageKey));
  let moved = 0;
  // CSP blocks the clean load saw as a new visitor that the main test did not report: added, so a
  // block is never missed because the main test's timing was different.
  const mainKeys = new Set(findings.filter((f) => f.pageUrl === clean.url && f.rule === "csp-violation").flatMap(messagesOf).map(messageKey));
  const missed = (clean.beforeCsp ?? []).filter((m) => !mainKeys.has(messageKey(m.text)));
  const added = cspFindings(clean.url, missed, { confirmedBy: "Seen on a clean load in a fresh browser with none of the test's own helpers" });
  for (const f of findings) {
    if (f.pageUrl !== clean.url || f.manual || !/^(csp-violation|console-error|console-error-third-party|js-exception)$/.test(f.rule) || f.agent === "web.console-clean") continue;
    const own = messagesOf(f);
    if (!own.length) continue;
    if (own.some((m) => keys.has(messageKey(m)))) {
      f.confirmedBy ??= "Seen again on a clean load of the page in a fresh browser, without any of the test's own helpers";
      continue;
    }
    toManual(
      f,
      `Seen while the test's own helpers were running, but not on a clean load of the same page in a fresh browser without them. It may come from the test itself, so a person should look at Chrome's Console before it counts as a bug.`,
      [`Open ${f.pageUrl} in Chrome (a private window, no extensions)`, "Open DevTools (F12), the Console tab", `Look for: "${own[0].slice(0, 160)}"`],
    );
    moved++;
  }
  return { moved, added };
}

/**
 * Round 10 (Lucky: "Chrome's Console shows 5 errors and 3 issues ... the tool says no errors"): the
 * consent-only tags of many sites (ads and analytics SDKs) stay quiet for a browser that says it is
 * automated (navigator.webdriver) or headless. The clean load uses its own Chrome that looks like a
 * visitor's: no automation flag, a normal Chrome name, an Indian English locale.
 */
async function launchLikeChrome(main: BrowserContext, signedIn: boolean): Promise<{ context: BrowserContext; close: () => Promise<void> }> {
  const state = signedIn ? await main.storageState().catch(() => undefined) : undefined;
  const proxyServer = process.env.HTTPS_PROXY || process.env.https_proxy;
  const own = await chromium
    .launch({ args: ["--disable-blink-features=AutomationControlled"], ...(proxyServer ? { proxy: { server: proxyServer, bypass: process.env.NO_PROXY || process.env.no_proxy } } : {}) })
    .catch(() => undefined);
  const base = own ?? main.browser();
  if (!base) return { context: main, close: async () => {} };
  const context = await base.newContext({ viewport: { width: 1366, height: 900 }, userAgent: CLEAN_CHROME_UA, locale: "en-IN", ...(state ? { storageState: state } : {}) });
  await context.addInitScript(CSP_WATCH).catch(() => {});
  return {
    context,
    close: async () => {
      await context.close().catch(() => {});
      if (own) await own.close().catch(() => {});
    },
  };
}

/**
 * Every Content-Security-Policy block the page reports (the "securitypolicyviolation" event the
 * browser fires for each one, the same list Chrome's Issues panel shows). It only listens.
 */
export const CSP_WATCH = `(function () {
  window.__glvCsp = [];
  document.addEventListener("securitypolicyviolation", function (e) {
    if (window.__glvCsp.length > 40 || e.disposition === "report") return;
    window.__glvCsp.push({ blocked: String(e.blockedURI || ""), directive: String(e.effectiveDirective || e.violatedDirective || ""), policy: String(e.originalPolicy || "").slice(0, 400), source: String(e.sourceFile || ""), line: e.lineNumber || 0, column: e.columnNumber || 0 });
  }, true);
})();`;

export interface CspEvent {
  blocked: string;
  directive: string;
  policy: string;
  source: string;
  line: number;
  column: number;
}

/**
 * A CSP block from the browser's event as a console line, in Chrome's own words, when the console
 * did not show it (or showed it in other words). Pure, for tests.
 */
export function cspEventMessage(e: CspEvent, pageUrl: string): Msg {
  const rule = (() => {
    const m = new RegExp(`(?:^|;)\\s*(${e.directive}\\s[^;]*)`, "i").exec(e.policy);
    return (m?.[1] ?? e.directive).trim().slice(0, 300);
  })();
  const blocked = e.blocked === "inline" ? "inline" : e.blocked === "eval" ? "eval" : e.blocked;
  const text =
    blocked === "inline"
      ? `Executing inline script violates the following Content Security Policy directive '${rule}'. The action has been blocked.`
      : blocked === "eval"
        ? `Evaluating a string as JavaScript (eval) violates the following Content Security Policy directive '${rule}'.`
        : /^connect-src/i.test(e.directive)
          ? `Connecting to '${blocked}' violates the following Content Security Policy directive: "${rule}". The action has been blocked.`
          : `Loading the resource '${blocked}' violates the following Content Security Policy directive: "${rule}". The action has been blocked.`;
  return { text, source: e.source || pageUrl, ...(e.line ? { line: e.line, column: e.column || 1 } : {}) };
}

/** One page's console errors, crashes, CSP blocks and failed requests on the clean load. */
interface PageLog {
  url: string;
  errors: Msg[];
  crashes: string[];
  csp: Msg[];
  failed: string[];
}

export const cleanConsoleAgent: SiteAgent = {
  id: "web.console-clean",
  name: "Console and CSP errors on a clean load",
  description:
    "Opens the site in its own Chrome with none of the test's helpers (no automation flag, a normal Chrome name), first as a new visitor, then accepts the cookie banner and reloads (many tags load only then) and opens the other pages. It reports console errors, Content-Security-Policy blocks and failed requests with the exact message, the blocked address, the rule and the script that caused it, and checks the main test's console errors were not caused by the test itself.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "site",
  async run({ browser, startUrl, site, pages, log }) {
    const { context, close } = await launchLikeChrome(browser, Boolean(site.loggedIn));
    const page = await context.newPage();
    let cur: PageLog = { url: startUrl, errors: [], crashes: [], csp: [], failed: [] };
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const t = m.text();
      const loc = m.location();
      if (isInfraUrl(loc.url ?? "") || /\/cdn-cgi\//.test(t) || MACHINE_NETWORK.test(t) || /^Failed to load resource/i.test(t)) return;
      const msg = { text: t.slice(0, /Content Security Policy/i.test(t) ? 2000 : 300), source: loc.url, ...(typeof loc.lineNumber === "number" && loc.lineNumber >= 0 ? { line: loc.lineNumber + 1, column: (loc.columnNumber ?? 0) + 1 } : {}) };
      const list = /Content Security Policy/i.test(t) ? cur.csp : cur.errors;
      // The same line again on the same page (a tag that retries) is one message.
      if (!list.some((m) => m.text === msg.text)) list.push(msg);
    });
    page.on("pageerror", (e) => !/\/cdn-cgi\//.test(e.stack ?? "") && cur.crashes.push(e.message.slice(0, 300)));
    page.on("requestfailed", (r) => {
      const err = r.failure()?.errorText ?? "";
      if (isInfraUrl(r.url()) || MACHINE_NETWORK.test(err) || /ERR_ABORTED|ERR_BLOCKED_BY_CSP|csp/i.test(err) || cur.failed.length > 20) return;
      cur.failed.push(`${r.method()} ${r.url().slice(0, 200)} (${err || "failed"})`);
    });
    page.on("response", (r) => {
      if (r.status() >= 400 && !isInfraUrl(r.url()) && cur.failed.length <= 20 && r.request().resourceType() !== "document") cur.failed.push(`${r.status()} ${r.request().method()} ${r.url().slice(0, 200)}`);
    });
    // The browser's own CSP events, for blocks the console worded differently or did not show.
    const drainCsp = async () => {
      const events = ((await page.evaluate("(window.__glvCsp || []).splice(0)").catch(() => [])) as CspEvent[]) ?? [];
      for (const e of events) {
        const host = (() => {
          try {
            return new URL(e.blocked).host;
          } catch {
            return e.blocked;
          }
        })();
        if (cur.csp.some((m) => (host && m.text.includes(host)) || (e.blocked === "inline" && /inline/i.test(m.text)))) continue;
        cur.csp.push(cspEventMessage(e, cur.url));
      }
    };
    const settle = async () => {
      await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
      await page.waitForTimeout(3_000);
      await drainCsp();
    };
    const logs: PageLog[] = [];
    const out: Finding[] = [];
    try {
      await page.goto(startUrl, { waitUntil: "load", timeout: 45_000 });
      await settle();
      const first = cur;
      // What each page showed before its cookie banner was accepted: a block missing there and present after comes from the consent-only tags.
      const before = new Map<string, Set<string>>();
      // Press Accept. What the press itself sets off (a tag that fires on the click) belongs to "after
      // accepting", not to the new visitor's load: the page's log is cut at the press.
      const acceptHere = async (log: PageLog): Promise<{ accepted: string; after: PageLog }> => {
        const cut = { errors: log.errors.length, csp: log.csp.length, crashes: log.crashes.length, failed: log.failed.length };
        const pressed = (await page.evaluate(ACCEPT_JS).catch(() => "")) as string;
        const after: PageLog = { url: log.url, errors: [], crashes: [], csp: [], failed: [] };
        if (!pressed) return { accepted: "", after };
        after.errors = log.errors.splice(cut.errors);
        after.csp = log.csp.splice(cut.csp);
        after.crashes = log.crashes.splice(cut.crashes);
        after.failed = log.failed.splice(cut.failed);
        before.set(log.url, new Set([...log.errors, ...log.csp].map((m) => messageKey(m.text))));
        return { accepted: pressed, after };
      };
      // Lucky: "After Accept the cookie banner, then reload, capture the console, CSP violations and
      // failed requests on every page."
      const press = await acceptHere(first);
      let accepted = press.accepted;
      cur = press.after;
      if (accepted) {
        await settle();
        await page.reload({ waitUntil: "load", timeout: 45_000 }).catch(() => {});
        await settle();
      }
      const home = cur;
      logs.push(home);
      const more = [...new Set(pages.filter((p) => (p.status ?? 0) > 0 && (p.status ?? 0) < 400 && /^https?:/.test(p.url)).map((p) => p.url.split("#")[0]))]
        .filter((u) => u !== startUrl.split("#")[0])
        .filter((u) => {
          try {
            return new URL(u).origin === new URL(startUrl).origin;
          } catch {
            return false;
          }
        })
        // One page per section (template), so 9 pages reach as much of the site as they can.
        .filter((u, i, all) => all.findIndex((x) => templateOf(x) === templateOf(u)) === i)
        .slice(0, 9);
      for (const u of more) {
        cur = { url: u, errors: [], crashes: [], csp: [], failed: [] };
        try {
          await page.goto(u, { waitUntil: "load", timeout: 30_000 });
          await settle();
          // A banner that shows only on some pages (or only after the home page): accepted where it shows, then that page reloaded.
          if (!accepted) {
            const p = await acceptHere(cur);
            accepted = p.accepted;
            if (accepted) {
              cur = p.after;
              await settle();
              await page.reload({ waitUntil: "load", timeout: 30_000 }).catch(() => {});
              await settle();
            }
          }
        } catch {
          /* a page that does not open is reported by the page checks */
        }
        logs.push(cur);
      }
      const firstKeys = new Set([...first.errors, ...first.csp].map((m) => messageKey(m.text)));
      site.cleanConsole = {
        url: startUrl,
        before: [...first.errors.map((m) => m.text), ...first.csp.map((m) => m.text), ...first.crashes],
        after: logs.flatMap((l) => [...l.errors.map((m) => m.text), ...l.csp.map((m) => m.text), ...l.crashes]).filter((t) => !firstKeys.has(messageKey(t))),
        accepted,
        beforeCsp: first.csp,
      };
      const total = (k: "errors" | "csp" | "failed") => logs.reduce((n, l) => n + l[k].length, 0);
      log(`Clean load (own Chrome, none of the test's helpers): ${first.errors.length + first.csp.length} console error(s) on ${startUrl} as a new visitor; ${accepted ? `after accepting the cookie banner ("${accepted}") and reloading, ` : "no cookie banner to accept; "}${total("errors")} console error(s), ${total("csp")} CSP block(s) and ${total("failed")} failed request(s) on ${logs.length} page(s)`);
      const when = accepted ? `after the cookie banner was accepted ("${accepted}") and the page reloaded: the scripts that load only with consent cause it` : "on a clean load in a normal Chrome";
      const confirmedBy = accepted
        ? "Seen in a fresh Chrome with none of the test's own helpers, after pressing the cookie banner's Accept button and reloading, as a visitor does"
        : "Seen in a fresh Chrome with none of the test's own helpers";
      const pagesOf = (key: string) => logs.filter((l) => [...l.errors, ...l.csp].some((m) => messageKey(m.text) === key)).map((l) => l.url);
      const short = (u: string) => {
        try {
          return new URL(u).pathname || "/";
        } catch {
          return u;
        }
      };
      const onPages = (key: string) => {
        const ps = pagesOf(key);
        return ps.length > 1 ? ` (on ${ps.length} of the ${logs.length} pages opened: ${ps.slice(0, 5).map(short).join(", ")}${ps.length > 5 ? "..." : ""})` : "";
      };
      // CSP blocks: those the new visitor already got are reported by the main test (and reconciled);
      // here, the ones that come after consent, or on other pages: one card per page with the same
      // blocks, and the other pages where the same blocks showed (Lucky: "on every page").
      const sets = new Map<string, { url: string; msgs: Msg[]; pages: string[] }>();
      for (const l of logs) {
        const own = new Map<string, Msg>();
        for (const m of l.csp) if (!firstKeys.has(messageKey(m.text)) && !own.has(messageKey(m.text))) own.set(messageKey(m.text), m);
        if (!own.size) continue;
        const sig = [...own.keys()].sort().join("|");
        const had = sets.get(sig);
        if (had) had.pages.push(l.url);
        else sets.set(sig, { url: l.url, msgs: [...own.values()], pages: [l.url] });
      }
      for (const set of sets.values()) {
        // Caused by consent only when the same page, before its banner was accepted, did not show it.
        const consentOnly = set.pages.some((u) => before.has(u) && set.msgs.every((m) => !before.get(u)!.has(messageKey(m.text))));
        const whenSet = consentOnly ? when : accepted ? `with cookies accepted ("${accepted}"), on a page opened after the banner` : when;
        for (const f of cspFindings(set.url, set.msgs, { when: whenSet, confirmedBy })) {
          f.title = f.title.replace(/violation\(s\)$/, consentOnly ? "violation(s) after accepting cookies" : "violation(s)");
          if (set.pages.length > 1) f.evidence = `${f.evidence ?? ""}\nWhere: the same block${set.msgs.length === 1 ? "" : "s"} on ${set.pages.length} of the ${logs.length} pages opened: ${set.pages.slice(0, 8).map(short).join(", ")}${set.pages.length > 8 ? "..." : ""}`;
          out.push(f);
        }
      }
      const origin = new URL(startUrl).origin;
      const third = (m: Msg) => {
        try {
          return Boolean(m.source) && new URL(m.source).origin !== origin;
        } catch {
          return false;
        }
      };
      const errSeen = new Map<string, { m: Msg; url: string }>();
      for (const l of logs) for (const m of [...l.errors, ...l.crashes.map((t) => ({ text: t, source: "" }))]) if (!firstKeys.has(messageKey(m.text)) && !errSeen.has(messageKey(m.text))) errSeen.set(messageKey(m.text), { m, url: l.url });
      // Round 12 (Lucky 8): browser notices that block nothing (vibrate before a tap, ResizeObserver
      // loops, deprecations) are information, not console errors.
      const all = [...errSeen.entries()];
      const notices = all.filter(([, x]) => HARMLESS_CONSOLE.test(x.m.text));
      const rest = all.filter((e) => !notices.includes(e));
      const add = (rule: string, severity: Finding["severity"], list: [string, { m: Msg; url: string }][], title: string, detail: string) => {
        if (!list.length) return;
        const at = list[0][1].url;
        const lines = list.map(([k, { m, url }]) => `${m.text}${m.source ? ` (from ${m.source}${m.line ? `, line ${m.line}` : ""})` : ""}${onPages(k) || (url !== startUrl ? ` (on ${short(url)})` : "")}`);
        out.push({
          ...finding({ category: "functional", rule, severity, title: `${lines.length} ${title}`, detail, pageUrl: at, evidence: lines.slice(0, 15).join("\n"), count: lines.length }),
          confirmedBy,
          steps: [`Open ${at} in Chrome (a private window)`, ...(accepted ? [`Press "${accepted}" on the cookie banner, then reload the page`] : []), "Open DevTools (F12), the Console tab", `See the red line: "${lines[0].slice(0, 200)}"`],
          expected: accepted ? "The Console shows no errors after the cookie banner is accepted." : "The Console shows no errors.",
          actual: lines[0].slice(0, 400),
        });
      };
      add("console-error", "medium", rest.filter(([, x]) => !third(x.m)), accepted ? "console error(s) after accepting cookies" : "console error(s) on a clean load", `These errors appear ${when}. Visitors get them too, so a tag or feature is broken.`);
      add("console-notice", "info", notices, "harmless browser notice(s) in the console", `The browser logged these ${when}, but they block nothing (a call refused until the visitor taps, a layout observer that skipped a frame, a feature that changes in a later browser version). Information only.`);
      add("console-error-third-party", "low", rest.filter(([, x]) => third(x.m)), accepted ? "console error(s) from third-party scripts after accepting cookies" : "console error(s) from third-party scripts", `These come from code loaded from other sites (tags, ads, chat) ${when}. They rarely break your page but are worth a look.`);
      // Requests that failed (not the test machine's own network): the site's own are the ones it can fix.
      const failedOwn = [...new Set(logs.flatMap((l) => l.failed.filter((x) => x.includes(origin)).map((x) => `${x}${l.url !== startUrl ? ` (on ${short(l.url)})` : ""}`)))];
      if (failedOwn.length) {
        out.push({
          ...finding({ category: "functional", rule: "failed-request-clean", severity: "low", title: `${failedOwn.length} request(s) to the site failed ${accepted ? "after accepting cookies" : "on a clean load"}`, detail: `The site's own files or calls failed ${when}. Each one is something a visitor's browser asked for and did not get.`, pageUrl: startUrl, evidence: failedOwn.slice(0, 12).join("\n"), count: failedOwn.length }),
          confirmedBy,
          steps: [`Open ${startUrl} in Chrome`, ...(accepted ? [`Press "${accepted}" on the cookie banner, then reload the page`] : []), "Open DevTools (F12), the Network tab", `Look for: ${failedOwn[0].slice(0, 160)}`],
          expected: "Every request the page makes to the site answers without an error.",
          actual: failedOwn[0].slice(0, 300),
        });
      }
    } catch (e) {
      log(`Clean load of ${startUrl} skipped: ${(e as Error).message.split("\n")[0]}`);
    } finally {
      await page.close().catch(() => {});
      await close();
    }
    return out;
  },
};
