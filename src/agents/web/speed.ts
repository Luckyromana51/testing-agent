import type { Page } from "playwright";
import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding, PageResult } from "../../types.js";
import type { PageAgent, PageSignals } from "../types.js";
import { MARK_JS } from "./shot.js";
import { toManual } from "../../manual-checks.js";

interface PageMetrics {
  ttfb: number;
  load: number;
  lcp: number;
  cls: number;
  weight: number;
  /** The main content element (LCP), as a short CSS name: "img.glv-particle-poster". */
  lcpEl?: string;
}

/** A short CSS name for the main content element, in the page: tag, id or first two classes, picture file. */
const DESCRIBE_JS = `function (el) {
  if (!el || !el.tagName) return "";
  var name = el.tagName.toLowerCase();
  if (el.id) name += "#" + el.id;
  else if (typeof el.className === "string" && el.className.trim()) name += "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".");
  var src = el.currentSrc || el.src || "";
  if (!src) { var bg = (getComputedStyle(el).backgroundImage || "").match(/url\\(["']?([^"')]+)/); if (bg) src = bg[1]; }
  if (src) { var file = String(src).split("?")[0].split("/").pop(); if (file) name += " (" + file.slice(0, 60) + ")"; }
  return name;
}`;

const LAB_NOTE =
  "Measured once from the testing server, so real visitors on other networks may see different numbers.";

/**
 * The page's speed numbers from the browser's own timing data.
 * CLS (round 6, Lucky: "CLS 0.80" while PageSpeed showed no problem): the largest burst of layout
 * shifts (shifts less than 1 s apart, a burst at most 5 s long), the way Chrome and PageSpeed count
 * it, and only shifts during the first load (up to 3 s after the page finished loading). Shifts the
 * test itself causes later (scrolling, opening menus, sliders turning) are not the first load.
 */
async function measure(page: Page): Promise<PageMetrics> {
  // A string, not a function: bundlers rewrite named functions in ways the browser cannot run.
  return (await page.evaluate(`new Promise(function (resolve) {
    var lcp = 0, lcpEl = null, shifts = [], describe = ${DESCRIBE_JS};
    try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { if (e.startTime >= lcp) { lcp = e.startTime; lcpEl = e.element || lcpEl; } }); }).observe({ type: "largest-contentful-paint", buffered: true }); } catch (e) {}
    try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { if (!e.hadRecentInput) shifts.push([e.startTime, e.value]); }); }).observe({ type: "layout-shift", buffered: true }); } catch (e) {}
    var nav = performance.getEntriesByType("navigation")[0] || {};
    var weight = performance.getEntriesByType("resource").reduce(function (s, e) { return s + (e.transferSize || 0); }, nav.transferSize || 0);
    setTimeout(function () {
      var end = (nav.loadEventEnd || performance.now()) + 3000, best = 0, cur = 0, first = -1, last = -1;
      shifts.sort(function (a, b) { return a[0] - b[0]; }).forEach(function (s) {
        if (s[0] > end) return;
        if (first < 0 || s[0] - last >= 1000 || s[0] - first >= 5000) { cur = 0; first = s[0]; }
        cur += s[1]; last = s[0]; if (cur > best) best = cur;
      });
      var lcpName = ""; try { lcpName = describe(lcpEl); } catch (e) {}
      resolve({ ttfb: nav.responseStart || 0, load: nav.loadEventEnd || 0, lcp: lcp, cls: best, weight: weight, lcpEl: lcpName });
    }, 200);
  })`)) as PageMetrics;
}

/** The largest burst of layout shifts, as `measure` counts it. Pure, for tests: shifts are [time ms, value]. */
export function clsOf(shifts: [number, number][], loadEnd: number): number {
  let best = 0, cur = 0, first = -1, last = -1;
  for (const [t, v] of [...shifts].sort((a, b) => a[0] - b[0])) {
    if (t > loadEnd + 3000) continue;
    if (first < 0 || t - last >= 1000 || t - first >= 5000) {
      cur = 0;
      first = t;
    }
    cur += v;
    last = t;
    best = Math.max(best, cur);
  }
  return best;
}

type Key = "lcp" | "ttfb" | "load" | "cls";
const RECHECK: Record<string, { key: Key; limit: number; label: string }> = {
  "perf:lcp": { key: "lcp", limit: 2500, label: "Main content appeared after" },
  "perf:ttfb": { key: "ttfb", limit: 800, label: "Server started answering after" },
  "slow-page": { key: "load", limit: 10_000, label: "Page finished loading after" },
  "perf:cls": { key: "cls", limit: 0.1, label: "Layout jump score (CLS)" },
};
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
/** A speed number as people read it: seconds, or the CLS score. */
const show = (key: Key, v: number) => (key === "cls" ? v.toFixed(2) : secs(v));
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
/** The number in a speed finding's title (ms, or the CLS score). */
const valueOf = (f: Pick<Finding, "rule" | "title">) =>
  f.rule === "perf:cls" ? Number(/CLS ([\d.]+)/.exec(f.title)?.[1] ?? 0) : Number(/([\d.]+) s/.exec(f.title)?.[1] ?? 0) * 1000;
/** Pages measured again alone, 3 times each (Lucky: a sample of 10 to 20). */
export const RECHECK_PAGES = 15;
/** Pages measured at the same time during the re-check (Lucky: 1 or 2). */
export const RECHECK_AT_ONCE: number = 2;
/** Pages cross-checked with PageSpeed Insights, when that is switched on (it takes 10 to 30 s a page). */
export const PAGESPEED_PAGES = 5;

/** The severity of a speed number, from Google's thresholds. Pure, for tests. */
export function speedSeverity(rule: string, ms: number): Finding["severity"] {
  if (rule === "perf:lcp") return ms > 4000 ? "high" : ms > 2500 ? "medium" : "info";
  if (rule === "perf:ttfb") return ms > 1800 ? "medium" : ms > 800 ? "low" : "info";
  if (rule === "slow-page") return ms > 10_000 ? "medium" : "info";
  if (rule === "perf:cls") return ms > 0.25 ? "medium" : ms > 0.1 ? "low" : "info";
  return "info";
}

/** The page template of an address: "/", "/contact", "/insights/*". */
function templateOf(url: string): string {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    return !parts.length ? "/" : parts.length === 1 ? `/${parts[0]}` : `/${parts[0]}/*`;
  } catch {
    return url;
  }
}

/**
 * Which pages to measure again alone: the slowest page of each kind of speed problem, then one page
 * of each page template (most common first), then the next slowest pages, up to RECHECK_PAGES.
 * Pure, for tests.
 */
export function recheckPlan(timing: Pick<Finding, "rule" | "title" | "pageUrl">[], max = RECHECK_PAGES): string[] {
  // How far over its limit a page is, so CLS and seconds sort together.
  const num = (f: Pick<Finding, "rule" | "title">) => valueOf(f) / (RECHECK[f.rule]?.limit ?? 1);
  const out: string[] = [];
  const add = (u: string) => {
    if (out.length < max && !out.includes(u)) out.push(u);
  };
  for (const rule of Object.keys(RECHECK)) {
    const worst = timing.filter((x) => x.rule === rule).sort((a, b) => num(b) - num(a))[0];
    if (worst) add(worst.pageUrl);
  }
  const byTemplate = new Map<string, string[]>();
  for (const f of timing) byTemplate.set(templateOf(f.pageUrl), [...(byTemplate.get(templateOf(f.pageUrl)) ?? []), f.pageUrl]);
  const templates = [...byTemplate.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const [t, urls] of templates) if (!out.some((u) => templateOf(u) === t)) add(urls[0]);
  // Then the slowest of the rest, so the sample is 10 to 20 pages when the site has that many.
  for (const f of [...timing].sort((a, b) => num(b) - num(a))) add(f.pageUrl);
  return out;
}

/** What a speed number measured alone says about its second confirmation. */
export const SPEED_CONFIRMED = "Measured again on its own after the main test: a clean first load in a fresh browser (empty cache, a normal Chrome, none of the test's own helpers), nothing clicked or scrolled, 3 runs, the median";

/** A number from PageSpeed Insights, and where it came from. */
export interface PsiNumber {
  value: number;
  /** "real visitors" (Chrome's field data for this page) or "lab test" (Lighthouse, mobile). */
  source: "real visitors" | "lab test";
}

/**
 * Whether our number and PageSpeed's differ a lot (Lucky, round 6: "If the numbers differ a lot, mark
 * needs confirmation"): PageSpeed says the page is fine where we say it is not, or our number is more
 * than twice PageSpeed's. PageSpeed being slower than us only backs the problem up. Pure, for tests.
 */
export function differsALot(ours: number, psi: number, limit: number): boolean {
  if (ours > limit && psi <= limit) return true;
  return psi > 0 && ours > psi * 2;
}

/** PageSpeed Insights' numbers for one page (free; PAGESPEED_API_KEY in .env raises its daily limit). */
export async function pageSpeedOf(url: string, timeoutMs = 90_000): Promise<Partial<Record<Key, PsiNumber>> | { error: string }> {
  const q = new URLSearchParams({ url, strategy: "mobile", category: "performance" });
  if (process.env.PAGESPEED_API_KEY) q.set("key", process.env.PAGESPEED_API_KEY);
  try {
    const res = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${q}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { error: `PageSpeed Insights answered HTTP ${res.status}${res.status === 429 ? " (its free daily limit; add PAGESPEED_API_KEY to .env)" : ""}` };
    const j = (await res.json()) as {
      loadingExperience?: { origin_fallback?: boolean; metrics?: Record<string, { percentile?: number }> };
      lighthouseResult?: { audits?: Record<string, { numericValue?: number }> };
    };
    const out: Partial<Record<Key, PsiNumber>> = {};
    const field = j.loadingExperience && !j.loadingExperience.origin_fallback ? j.loadingExperience.metrics ?? {} : {};
    const audits = j.lighthouseResult?.audits ?? {};
    const pick = (key: Key, fieldName: string, audit: string, scale = 1) => {
      const f = field[fieldName]?.percentile;
      if (typeof f === "number") out[key] = { value: f / scale, source: "real visitors" };
      else if (typeof audits[audit]?.numericValue === "number") out[key] = { value: audits[audit].numericValue!, source: "lab test" };
    };
    pick("lcp", "LARGEST_CONTENTFUL_PAINT_MS", "largest-contentful-paint");
    pick("cls", "CUMULATIVE_LAYOUT_SHIFT_SCORE", "cumulative-layout-shift", 100);
    pick("ttfb", "EXPERIMENTAL_TIME_TO_FIRST_BYTE", "server-response-time");
    return out;
  } catch (e) {
    return { error: `PageSpeed Insights did not answer (${(e as Error).message.split("\n")[0]})` };
  }
}

/**
 * Speed is measured while many pages load at once, which slows the site down and makes numbers jump
 * from test to test (Lucky saw LCP 4.1 s, 4.6 s, 14.7 s, 9.0 s and 8.1 s on the same site). So after
 * the main test and the other site-wide checks, a sample of 10 to 20 pages is measured again, one or
 * two at a time, 3 times each, on a clean first load (a fresh tab, nothing clicked or scrolled), and
 * the median is the number reported. Round 6 adds the layout jump score (CLS) to this.
 * - the median sets the severity and the score (a page that is fast alone is dropped);
 * - pages of the same template as a page that was fast alone are dropped too, for the same reason;
 * - the rest keep their main-test number as information only, marked "measured under load": it is
 *   not scored and never makes "Fix these 5 first".
 * With `pageSpeed` (master control, off by default), up to 5 of the pages still slow are checked with
 * PageSpeed Insights too; when the numbers differ a lot, the finding becomes "Needs confirmation".
 */
export async function recheckSpeed(
  context: import("playwright").BrowserContext,
  findings: Finding[],
  parallel: number,
  log: (m: string) => void,
  max = RECHECK_PAGES,
  opts: {
    pageSpeed?: boolean;
    psi?: typeof pageSpeedOf;
    /**
     * Round 9 (Lucky: "Measure on a clean first load, alone"): a fresh browser for each run, with a
     * normal Chrome name, an empty cache and none of the test's own blocking rules or helpers. Without
     * it, each run opens a fresh tab in `context`.
     */
    cleanContext?: () => Promise<import("playwright").BrowserContext>;
  } = {},
): Promise<void> {
  const timing = findings.filter((f) => f.rule in RECHECK);
  if (!timing.length) return;
  const plan = recheckPlan(timing, max);
  log(`Measuring ${plan.length} page${plan.length === 1 ? "" : "s"} again for speed and layout jumps, on a clean first load, 3 times each, ${RECHECK_AT_ONCE === 1 ? "one page" : `${RECHECK_AT_ONCE} pages`} at a time`);
  const alone = new Map<string, Record<Key, number[]>>();
  /** The main content element seen on the clean loads, by page. */
  const lcpEls = new Map<string, string>();
  const measureAlone = async (url: string) => {
    const values: Record<Key, number[]> = { lcp: [], ttfb: [], load: [], cls: [] };
    for (let i = 0; i < 3; i++) {
      const fresh = opts.cleanContext ? await opts.cleanContext().catch(() => undefined) : undefined;
      const page = await (fresh ?? context).newPage();
      try {
        await page.goto(url, { waitUntil: "load", timeout: 45_000 });
        // Late layout jumps (a banner, a web font) happen in the seconds after loading: wait for them,
        // without touching the page.
        await page.waitForTimeout(1500);
        const m = await measure(page);
        if (m.lcpEl) lcpEls.set(url, m.lcpEl);
        for (const k of ["lcp", "ttfb", "load"] as const) if (m[k]) values[k].push(m[k]);
        // No layout jump at all is a real number (0), unlike a missing time.
        if (m.load) values.cls.push(m.cls);
      } catch {
        /* a failed load is not a speed number */
      } finally {
        await page.close().catch(() => {});
        await fresh?.close().catch(() => {});
      }
    }
    alone.set(url, values);
  };
  for (let i = 0; i < plan.length; i += RECHECK_AT_ONCE) await Promise.all(plan.slice(i, i + RECHECK_AT_ONCE).map(measureAlone));
  const drop = new Set<Finding>();
  /** Templates whose page was fast when measured alone, by rule. */
  const fastTemplate = new Map<string, Set<string>>();
  const slowTemplate = new Map<string, Set<string>>();
  for (const [url, values] of alone) {
    for (const [rule, r] of Object.entries(RECHECK)) {
      const v = values[r.key];
      if (v.length < 2) continue;
      const mid = median(v);
      const t = templateOf(url);
      if (mid <= r.limit) (fastTemplate.get(rule) ?? fastTemplate.set(rule, new Set()).get(rule)!).add(t);
      else (slowTemplate.get(rule) ?? slowTemplate.set(rule, new Set()).get(rule)!).add(t);
      const f = timing.find((x) => x.rule === rule && x.pageUrl === url);
      if (!f) continue;
      const list = v.map((x) => show(r.key, x)).join(", ");
      if (mid <= r.limit) {
        drop.add(f);
        log(`${url}: ${r.label} ${list} when measured alone: ${r.key === "cls" ? "the layout does not jump on a clean first load" : "fast enough"}, so the first number was the test's own load${r.key === "cls" ? " or its own scrolling and clicks" : ""}`);
        continue;
      }
      const first = valueOf(f);
      const over = v.filter((x) => x > r.limit).length;
      f.title = r.key === "cls" ? f.title.replace(/CLS [\d.]+/, `CLS ${show("cls", mid)}`) : f.title.replace(/[\d.]+ s/, secs(mid));
      // The clean number sets the severity (and so the score), not the number taken under load.
      f.severity = speedSeverity(rule, mid);
      f.evidence = `${r.label} ${list} (3 runs on a clean first load, ${RECHECK_AT_ONCE === 1 ? "one page" : `at most ${RECHECK_AT_ONCE} pages`} at a time, after the main test; during the main test: ${show(r.key, first)})`;
      f.measure = { values: v, median: mid, limit: r.limit, alone: true, ...(r.key === "cls" ? { unit: "cls" as const } : {}) };
      f.reproduced = { tries: v.length, failed: over };
      f.confidence = over >= 2 ? "high" : "medium";
      f.confirmedBy = SPEED_CONFIRMED;
      f.expected =
        r.key === "lcp" ? `The main content shows within ${secs(r.limit)}.` : r.key === "ttfb" ? `The server starts answering within ${secs(r.limit)}.` : r.key === "cls" ? `The layout jump score (CLS) stays under ${r.limit} while the page loads.` : `The page finishes loading within ${secs(r.limit)}.`;
      const el = r.key === "lcp" ? lcpEls.get(url) ?? f.lcpElement : undefined;
      if (el) f.lcpElement = el;
      f.actual = `${show(r.key, mid)}: the median of ${list} in 3 runs, measured on its own on a clean first load.${el ? ` The main content element is ${el}.` : ""}`;
      if (el) f.evidence += `. Main content element (LCP): ${el}, ${secs(mid)}`;
      f.steps =
        r.key === "cls"
          ? [`Open ${f.pageUrl} in a fresh browser window and do not scroll or click`, "Watch whether text, buttons or pictures move after they appear (Chrome DevTools > Performance shows Layout shifts, or use PageSpeed Insights)", `Repeat 3 times: the middle score here was ${show("cls", mid)}`]
          : [`Open ${f.pageUrl} in a fresh browser window`, `Time how long until ${r.key === "lcp" ? "the main picture or heading shows" : r.key === "ttfb" ? "the server starts sending the page" : "the page stops loading"} (Chrome DevTools > Performance, or PageSpeed Insights)`, `Repeat 3 times and take the middle number: ${secs(mid)} here`];
      f.underLoad = false;
      // Round 8 (Lucky: "CLS went 0.11, 0.13, 0.19"): runs that disagree (some under the limit, some
      // over), or a layout jump score that varies a lot between runs, need a person to confirm.
      const spread = r.key === "cls" && Math.min(...v) > 0 && Math.max(...v) / Math.min(...v) > 1.5;
      if ((over > 0 && over < v.length) || spread) {
        toManual(
          f,
          "needs-confirmation",
          `The 3 runs on a clean first load differ (${list}): ${over} of ${v.length} over the limit of ${show(r.key, r.limit)}. The number is not steady, so a person should confirm it before it counts as a bug.`,
          [`Open https://pagespeed.web.dev/ and test ${f.pageUrl} 2 or 3 times`, `Look at ${r.key === "cls" ? "Cumulative Layout Shift" : r.key === "lcp" ? "Largest Contentful Paint" : r.key === "ttfb" ? "Time to First Byte" : "the load time"}`, `Check that it stays ${r.key === "cls" ? `under ${r.limit}` : `under ${secs(r.limit)}`}: this test saw ${list}`],
        );
        log(`${url}: ${r.label} ${list} varies between runs, marked "needs confirmation"`);
      }
    }
  }
  // Round 12 (Lucky 6: "LCP 3.0 s was High on 15 pages"): a page not measured alone takes the level
  // of the clean number of its page type (the number the card shows), not the number taken under load.
  const cleanOf = new Map<string, number>();
  for (const [url, values] of alone)
    for (const [rule, r] of Object.entries(RECHECK)) {
      const v = values[r.key];
      if (v.length < 2) continue;
      const k = `${rule}|${templateOf(url)}`;
      cleanOf.set(k, Math.max(cleanOf.get(k) ?? 0, median(v)));
    }
  for (const f of timing) {
    if (f.measure?.alone || drop.has(f)) continue;
    const t = templateOf(f.pageUrl);
    const clean = cleanOf.get(`${f.rule}|${t}`);
    if (clean !== undefined && f.rule !== "perf:cls" && speedSeverity(f.rule, clean) !== "info") f.severity = speedSeverity(f.rule, clean);
    // A page of the same kind was fast when measured alone, and none was slow: the slow number was the test's own load.
    if (fastTemplate.get(f.rule)?.has(t) && !slowTemplate.get(f.rule)?.has(t)) {
      drop.add(f);
      continue;
    }
    // A layout jump not seen again on a clean first load is not counted (it may be the test's own scrolling).
    if (f.rule === "perf:cls" && !alone.has(f.pageUrl)) {
      f.severity = "info";
      f.confidence = "low";
      f.detail += " Not measured again on its own, so it may come from the test's own scrolling or clicks: shown as information only.";
      continue;
    }
    if (parallel > 2) {
      // Not measured alone: shown as information, not scored, never a top fix.
      f.underLoad = true;
      f.severity = "info";
      f.detail += ` Measured under load: ${parallel} pages were tested at the same time, so this number may be higher than a visitor sees. Shown as information only: the score uses the pages measured on their own.`;
      f.confidence = "low";
    }
  }
  if (drop.size) log(`Speed: ${drop.size} slow result${drop.size === 1 ? "" : "s"} left out, because the page (or a page of the same kind) was fast when measured alone`);
  for (let i = findings.length - 1; i >= 0; i--) if (drop.has(findings[i])) findings.splice(i, 1);
  if (opts.pageSpeed) await crossCheckPageSpeed(findings, log, opts.psi ?? pageSpeedOf);
}

/** Round 6: the optional PageSpeed Insights cross-check of the speed problems that are left. */
async function crossCheckPageSpeed(findings: Finding[], log: (m: string) => void, psi: typeof pageSpeedOf): Promise<void> {
  const left = findings.filter((f) => f.measure?.alone && f.rule in RECHECK && RECHECK[f.rule].key !== "load" && !f.manual);
  const pages = [...new Set(left.map((f) => f.pageUrl))].slice(0, PAGESPEED_PAGES);
  if (!pages.length) return;
  log(`Cross-checking ${pages.length} page${pages.length === 1 ? "" : "s"} with PageSpeed Insights`);
  for (const url of pages) {
    const got = await psi(url);
    if ("error" in got) {
      log(`${url}: ${got.error}; the speed numbers stay as measured`);
      continue;
    }
    for (const f of left.filter((x) => x.pageUrl === url)) {
      const r = RECHECK[f.rule];
      const p = got[r.key];
      if (!p) continue;
      const ours = f.measure!.median;
      const theirs = `PageSpeed Insights (${p.source}): ${show(r.key, p.value)}`;
      f.evidence = `${f.evidence ?? ""} ${theirs}.`.trim();
      if (differsALot(ours, p.value, r.limit)) {
        toManual(
          f,
          "needs-confirmation",
          `This test measured ${show(r.key, ours)}, but ${theirs}. The numbers differ a lot, so a person should confirm it before it counts as a bug.`,
          [`Open https://pagespeed.web.dev/ and test ${url}`, `Look at ${r.key === "cls" ? "Cumulative Layout Shift" : r.key === "lcp" ? "Largest Contentful Paint" : "Time to First Byte"} for mobile${p.source === "real visitors" ? " (the real visitors' numbers at the top)" : ""}`, `Check that it is ${r.key === "cls" ? `under ${r.limit}` : `under ${secs(r.limit)}`}: this test saw ${show(r.key, ours)}`],
        );
        log(`${url}: ${f.title} differs a lot from PageSpeed Insights (${show(r.key, p.value)}), marked "needs confirmation"`);
      } else f.confirmedBy = `${SPEED_CONFIRMED}; ${theirs} agrees`;
    }
  }
}

/**
 * Speed numbers from the browser's own timing data, judged against Google's Core Web Vitals
 * thresholds (LCP good under 2.5 s, poor over 4 s; CLS good under 0.1, poor over 0.25; TTFB good under 0.8 s).
 */
export async function speedFindings(page: Page, url: string, result: PageResult, signals?: PageSignals): Promise<Finding[]> {
  const m = await measure(page);
  // Round 11 (Lucky A11: "a huge page was missed"): the browser's timing data counts 0 bytes for
  // files from other sites that do not allow it (most CDNs), so the network's own sizes count too.
  const netBytes = (signals?.responses ?? []).reduce((sum, r) => sum + (r.bytes > 0 ? r.bytes : 0), 0);
  if (netBytes > m.weight) m.weight = netBytes;
  const elements = Number(await page.evaluate("document.getElementsByTagName('*').length").catch(() => 0)) || 0;

  result.metrics = {
    ttfbMs: Math.round(m.ttfb),
    lcpMs: m.lcp ? Math.round(m.lcp) : null,
    cls: Math.round(m.cls * 1000) / 1000,
    loadMs: m.load ? Math.round(m.load) : null,
    bytes: m.weight,
  };
  if (m.load) result.loadMs = Math.round(m.load);

  const out: Finding[] = [];
  const add = (rule: string, severity: Finding["severity"], title: string, detail: string) =>
    out.push(finding({ category: "performance", rule, severity, title, detail: `${detail} ${LAB_NOTE}`, pageUrl: url }));
  const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

  if (m.lcp > 2500) {
    add(
      "perf:lcp",
      m.lcp > 4000 ? "high" : "medium",
      `Main content takes ${sec(m.lcp)} to appear (LCP)`,
      "Largest Contentful Paint should be under 2.5 s (Google ranks pages over 4 s as poor). Compress and resize the main image, preload it, and cut render-blocking scripts and fonts.",
    );
    // Round 9 (Lucky: "Show the LCP element and the value"): which element was the main content.
    if (m.lcpEl) {
      const f = out[out.length - 1];
      f.lcpElement = m.lcpEl;
      f.evidence = `Main content element (LCP): ${m.lcpEl}, ${sec(m.lcp)}`;
    }
    // The picture outlines the main element itself (usually the hero image), so the fix is clear.
    const marked = (await page
      .evaluate(
        `new Promise(function (resolve) {
          var MARK = ${MARK_JS};
          try {
            new PerformanceObserver(function (l) {
              var e = l.getEntries(); var el = e.length && e[e.length - 1].element;
              if (el) MARK(el, "lcp");
              resolve(!!el);
            }).observe({ type: "largest-contentful-paint", buffered: true });
          } catch (e) { resolve(false); }
          setTimeout(function () { resolve(false); }, 300);
        })`,
      )
      .catch(() => false)) as boolean;
    if (marked) out[out.length - 1].marked = "lcp";
  } else if (m.load > 10_000) {
    add(
      "slow-page",
      "medium",
      `Page takes ${sec(m.load)} to finish loading`,
      "The main content shows quickly, but the page keeps loading for a long time. Defer or lazy-load scripts, videos and images below the fold.",
    );
  }
  if (m.cls > 0.1) {
    add(
      "perf:cls",
      m.cls > 0.25 ? "medium" : "low",
      `Layout jumps while loading (CLS ${m.cls.toFixed(2)})`,
      "Content moves after it appears, which causes mis-taps. Set width and height on images and embeds, and reserve space for banners.",
    );
  }
  if (m.ttfb > 800) {
    add(
      "perf:ttfb",
      m.ttfb > 1800 ? "medium" : "low",
      `Server takes ${sec(m.ttfb)} to start answering`,
      "Time to first byte should be under 0.8 s. Turn on page caching (LiteSpeed Cache, a CDN), and check slow database queries.",
    );
  }
  if (m.weight > 3_000_000) {
    add(
      "heavy-page",
      // Round 12 (Lucky 6: "page weight is its own bug"): no number in the title, so every heavy page
      // joins one bug; the size is in the evidence, and the card shows the range and the pages.
      m.weight > 10_000_000 ? "high" : "medium",
      "Page is heavy to download",
      "Heavy pages are slow on mobile data. Compress images (WebP or AVIF), lazy-load videos, and remove unused scripts.",
    );
    out[out.length - 1].evidence = `Downloaded while loading: ${(m.weight / 1_000_000).toFixed(1)} MB in ${signals?.responses.length ?? "?"} files${heaviest(signals)}`;
  }
  // Round 11 (Lucky A11): a page with a very large number of elements is slow to draw and to scroll on
  // phones, even when it downloads little.
  if (elements > DOM_LIMIT) {
    add(
      "perf:dom-size",
      elements > DOM_LIMIT * 3 ? "medium" : "low",
      `Page has ${elements.toLocaleString("en-US")} elements (very large)`,
      `Pages over about ${DOM_LIMIT.toLocaleString("en-US")} elements are slow to draw, scroll and update on phones. Show long lists in pages or load them as the visitor scrolls, and remove hidden copies of menus and content.`,
    );
    out[out.length - 1].evidence = `Elements on the page: ${elements.toLocaleString("en-US")} (limit used: ${DOM_LIMIT.toLocaleString("en-US")})`;
  }
  return out;
}

/** Round 11: elements on one page above which drawing and scrolling slow down on phones. */
export const DOM_LIMIT = 3000;

/** The three biggest files a page downloaded, for the heavy-page evidence. */
function heaviest(signals?: PageSignals): string {
  const big = [...(signals?.responses ?? [])].sort((a, b) => b.bytes - a.bytes).slice(0, 3).filter((r) => r.bytes > 200_000);
  if (!big.length) return "";
  return `. Biggest: ${big.map((r) => `${r.url.replace(/[?#].*$/, "").split("/").pop() || r.url} (${(r.bytes / 1_000_000).toFixed(1)} MB)`).join(", ")}`;
}

export const speedAgent: PageAgent = {
  id: "web.speed",
  name: "Speed (Core Web Vitals)",
  description:
    "Measures how fast the main content appears (LCP), layout jumps (CLS), server response time and download size, against Google's thresholds.",
  category: "performance",
  engine: "web",
  products: WEB_PRODUCTS,
  stage: "page",
  skipErrorPages: true,
  run: ({ page, url, result, signals }) => speedFindings(page, url, result, signals),
};
