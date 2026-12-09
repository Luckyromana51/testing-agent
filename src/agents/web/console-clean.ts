import type { Browser, BrowserContext } from "playwright";
import { isInfraUrl } from "../../infra-noise.js";
import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding } from "../../types.js";
import type { PageSignals, SiteAgent } from "../types.js";
import { cspFindings } from "./signals.js";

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

async function cleanContext(main: BrowserContext, signedIn: boolean): Promise<{ context: BrowserContext; own: boolean }> {
  const browser: Browser | null = main.browser();
  if (!browser) return { context: main, own: false };
  const state = signedIn ? await main.storageState().catch(() => undefined) : undefined;
  return { context: await browser.newContext({ viewport: { width: 1366, height: 900 }, userAgent: CLEAN_CHROME_UA, ...(state ? { storageState: state } : {}) }), own: true };
}

export const cleanConsoleAgent: SiteAgent = {
  id: "web.console-clean",
  name: "Console and CSP errors on a clean load",
  description:
    "Opens the home page in a fresh browser with none of the test's own helpers, first as a new visitor and then after accepting the cookie banner (many tags load only then), and reports console errors and Content-Security-Policy blocks with the exact message, the blocked address, the rule and the script that caused it. It also checks the main test's console errors were not caused by the test itself.",
  category: "functional",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "site",
  async run({ browser, startUrl, site, log }) {
    const { context, own } = await cleanContext(browser, Boolean(site.loggedIn));
    const page = await context.newPage();
    const msgs: Msg[] = [];
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      const t = m.text();
      const loc = m.location();
      if (isInfraUrl(loc.url ?? "") || /\/cdn-cgi\//.test(t) || MACHINE_NETWORK.test(t) || /^Failed to load resource/i.test(t)) return;
      msgs.push({ text: t.slice(0, /Content Security Policy/i.test(t) ? 2000 : 300), source: loc.url, ...(typeof loc.lineNumber === "number" && loc.lineNumber >= 0 ? { line: loc.lineNumber + 1, column: (loc.columnNumber ?? 0) + 1 } : {}) });
    });
    const crashes: string[] = [];
    page.on("pageerror", (e) => !/\/cdn-cgi\//.test(e.stack ?? "") && crashes.push(e.message.slice(0, 300)));
    const out: Finding[] = [];
    try {
      await page.goto(startUrl, { waitUntil: "load", timeout: 45_000 });
      await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => {});
      await page.waitForTimeout(2_500);
      const before = msgs.length;
      const crashesBefore = crashes.length;
      const accepted = (await page.evaluate(ACCEPT_JS).catch(() => "")) as string;
      if (accepted) {
        await page.waitForTimeout(3_000);
        await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
        await page.waitForTimeout(3_000);
      }
      const first = msgs.slice(0, before);
      const firstKeys = new Set(first.map((m) => messageKey(m.text)));
      // Only what appeared after accepting, and was not there before.
      const later = msgs.slice(before).filter((m) => !firstKeys.has(messageKey(m.text)));
      site.cleanConsole = {
        url: startUrl,
        before: [...first.map((m) => m.text), ...crashes.slice(0, crashesBefore)],
        after: [...later.map((m) => m.text), ...crashes.slice(crashesBefore)],
        accepted,
        beforeCsp: first.filter((m) => /Content Security Policy/i.test(m.text)),
      };
      log(`Clean load of ${startUrl} (fresh browser, none of the test's helpers): ${first.length} console error${first.length === 1 ? "" : "s"} as a new visitor${accepted ? `, ${later.length} more after accepting the cookie banner ("${accepted}")` : ", no cookie banner to accept"}`);
      if (!accepted || !later.length) return out;
      const when = `after the cookie banner was accepted ("${accepted}"): the scripts that load only with consent cause it`;
      const confirmedBy = "Seen on a clean load in a fresh browser with none of the test's own helpers, after pressing the cookie banner's Accept button as a visitor does";
      const csp = later.filter((m) => /Content Security Policy/i.test(m.text));
      for (const f of cspFindings(startUrl, csp, { when, confirmedBy })) {
        f.title = f.title.replace(/violation\(s\)$/, "violation(s) after accepting cookies");
        out.push(f);
      }
      const origin = new URL(startUrl).origin;
      const third = (m: Msg) => {
        try {
          return Boolean(m.source) && new URL(m.source).origin !== origin;
        } catch {
          return false;
        }
      };
      const rest = later.filter((m) => !csp.includes(m));
      const ownErrors = rest.filter((m) => !third(m));
      const theirs = rest.filter(third);
      const add = (rule: string, severity: Finding["severity"], list: Msg[], title: string, detail: string) => {
        if (!list.length) return;
        const lines = [...new Set(list.map((m) => `${m.text}${m.source ? ` (from ${m.source}${m.line ? `, line ${m.line}` : ""})` : ""}`))];
        out.push({
          ...finding({ category: "functional", rule, severity, title: `${lines.length} ${title}`, detail, pageUrl: startUrl, evidence: lines.slice(0, 15).join("\n"), count: lines.length }),
          confirmedBy,
          steps: [`Open ${startUrl} in Chrome (a private window)`, `Press "${accepted}" on the cookie banner`, "Open DevTools (F12), the Console tab", `See the red line: "${lines[0].slice(0, 200)}"`],
          expected: "The Console shows no errors after the cookie banner is accepted.",
          actual: lines[0].slice(0, 400),
        });
      };
      add("console-error", "medium", [...ownErrors, ...crashes.slice(crashesBefore).map((t) => ({ text: t, source: "" }))], "console error(s) after accepting cookies", `These errors appear only ${when}. Visitors who accept cookies get them, so a tag or feature that needs consent is broken.`);
      add("console-error-third-party", "low", theirs, "console error(s) from third-party scripts after accepting cookies", `These come from code loaded from other sites (tags, ads, chat) ${when}. They rarely break your page but are worth a look.`);
    } catch (e) {
      log(`Clean load of ${startUrl} skipped: ${(e as Error).message.split("\n")[0]}`);
    } finally {
      await page.close().catch(() => {});
      if (own) await context.close().catch(() => {});
    }
    return out;
  },
};
