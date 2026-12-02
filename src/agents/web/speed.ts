import type { Page } from "playwright";
import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding, PageResult } from "../../types.js";
import type { PageAgent } from "../types.js";
import { MARK_JS } from "./shot.js";

interface PageMetrics {
  ttfb: number;
  load: number;
  lcp: number;
  cls: number;
  weight: number;
}

const LAB_NOTE =
  "Measured once from the testing server, so real visitors on other networks may see different numbers.";

/** The page's speed numbers from the browser's own timing data. */
async function measure(page: Page): Promise<PageMetrics> {
  // A string, not a function: bundlers rewrite named functions in ways the browser cannot run.
  return (await page.evaluate(`new Promise(function (resolve) {
    var lcp = 0, cls = 0;
    try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { lcp = Math.max(lcp, e.startTime); }); }).observe({ type: "largest-contentful-paint", buffered: true }); } catch (e) {}
    try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { if (!e.hadRecentInput) cls += e.value; }); }).observe({ type: "layout-shift", buffered: true }); } catch (e) {}
    var nav = performance.getEntriesByType("navigation")[0] || {};
    var weight = performance.getEntriesByType("resource").reduce(function (s, e) { return s + (e.transferSize || 0); }, nav.transferSize || 0);
    setTimeout(function () { resolve({ ttfb: nav.responseStart || 0, load: nav.loadEventEnd || 0, lcp: lcp, cls: cls, weight: weight }); }, 200);
  })`)) as PageMetrics;
}

const RECHECK: Record<string, { key: "lcp" | "ttfb" | "load"; limit: number; label: string }> = {
  "perf:lcp": { key: "lcp", limit: 2500, label: "Main content appeared after" },
  "perf:ttfb": { key: "ttfb", limit: 800, label: "Server started answering after" },
  "slow-page": { key: "load", limit: 10_000, label: "Page finished loading after" },
};
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
/** Pages measured again alone, 3 times each (Lucky: a sample of 10 to 20). */
export const RECHECK_PAGES = 15;
/** Pages measured at the same time during the re-check (Lucky: 1 or 2). */
export const RECHECK_AT_ONCE: number = 2;

/** The severity of a speed number, from Google's thresholds. Pure, for tests. */
export function speedSeverity(rule: string, ms: number): Finding["severity"] {
  if (rule === "perf:lcp") return ms > 4000 ? "high" : ms > 2500 ? "medium" : "info";
  if (rule === "perf:ttfb") return ms > 1800 ? "medium" : ms > 800 ? "low" : "info";
  if (rule === "slow-page") return ms > 10_000 ? "medium" : "info";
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
  const num = (f: Pick<Finding, "title">) => Number(/([\d.]+) s/.exec(f.title)?.[1] ?? 0);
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

/**
 * Speed is measured while many pages load at once, which slows the site down and makes numbers jump
 * from test to test (Lucky saw LCP 4.1 s, 4.6 s, 14.7 s, 9.0 s and 8.1 s on the same site). So after
 * the main test and the other site-wide checks, a sample of 10 to 20 pages is measured again, one or
 * two at a time, 3 times each, and the median is the number reported:
 * - the median sets the severity and the score (a page that is fast alone is dropped);
 * - pages of the same template as a page that was fast alone are dropped too, for the same reason;
 * - the rest keep their main-test number as information only, marked "measured under load": it is
 *   not scored and never makes "Fix these 5 first".
 */
export async function recheckSpeed(context: import("playwright").BrowserContext, findings: Finding[], parallel: number, log: (m: string) => void, max = RECHECK_PAGES): Promise<void> {
  const timing = findings.filter((f) => f.rule in RECHECK);
  if (!timing.length) return;
  const plan = recheckPlan(timing, max);
  log(`Measuring ${plan.length} page${plan.length === 1 ? "" : "s"} again for speed, 3 times each, ${RECHECK_AT_ONCE === 1 ? "one page" : `${RECHECK_AT_ONCE} pages`} at a time`);
  const alone = new Map<string, Record<"lcp" | "ttfb" | "load", number[]>>();
  const measureAlone = async (url: string) => {
    const values = { lcp: [] as number[], ttfb: [] as number[], load: [] as number[] };
    for (let i = 0; i < 3; i++) {
      const page = await context.newPage();
      try {
        await page.goto(url, { waitUntil: "load", timeout: 45_000 });
        await page.waitForTimeout(500);
        const m = await measure(page);
        for (const k of ["lcp", "ttfb", "load"] as const) if (m[k]) values[k].push(m[k]);
      } catch {
        /* a failed load is not a speed number */
      } finally {
        await page.close().catch(() => {});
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
      if (mid <= r.limit) {
        drop.add(f);
        log(`${url}: ${r.label} ${v.map(secs).join(", ")} when measured alone: fast enough, so the slow first number was the test's own load`);
        continue;
      }
      const first = Number(/([\d.]+) s/.exec(f.title)?.[1] ?? 0) * 1000;
      const over = v.filter((x) => x > r.limit).length;
      f.title = f.title.replace(/[\d.]+ s/, secs(mid));
      // The clean number sets the severity (and so the score), not the number taken under load.
      f.severity = speedSeverity(rule, mid);
      f.evidence = `${r.label} ${v.map(secs).join(", ")} (3 runs, ${RECHECK_AT_ONCE === 1 ? "one page" : `at most ${RECHECK_AT_ONCE} pages`} at a time, after the main test; during the main test: ${secs(first)})`;
      f.measure = { values: v, median: mid, limit: r.limit, alone: true };
      f.reproduced = { tries: v.length, failed: over };
      f.confidence = over >= 2 ? "high" : "medium";
      f.expected = r.key === "lcp" ? `The main content shows within ${secs(r.limit)}.` : r.key === "ttfb" ? `The server starts answering within ${secs(r.limit)}.` : `The page finishes loading within ${secs(r.limit)}.`;
      f.actual = `${secs(mid)}: the median of ${v.map(secs).join(", ")} in 3 runs, measured on its own.`;
      f.steps = [`Open ${f.pageUrl} in a fresh browser window`, `Time how long until ${r.key === "lcp" ? "the main picture or heading shows" : r.key === "ttfb" ? "the server starts sending the page" : "the page stops loading"} (Chrome DevTools > Performance, or PageSpeed Insights)`, `Repeat 3 times and take the middle number: ${secs(mid)} here`];
      f.underLoad = false;
    }
  }
  for (const f of timing) {
    if (f.measure?.alone || drop.has(f)) continue;
    const t = templateOf(f.pageUrl);
    // A page of the same kind was fast when measured alone, and none was slow: the slow number was the test's own load.
    if (fastTemplate.get(f.rule)?.has(t) && !slowTemplate.get(f.rule)?.has(t)) {
      drop.add(f);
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
}

/**
 * Speed numbers from the browser's own timing data, judged against Google's Core Web Vitals
 * thresholds (LCP good under 2.5 s, poor over 4 s; CLS good under 0.1, poor over 0.25; TTFB good under 0.8 s).
 */
export async function speedFindings(page: Page, url: string, result: PageResult): Promise<Finding[]> {
  const m = await measure(page);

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
      m.weight > 6_000_000 ? "high" : "medium",
      `Page downloads ${(m.weight / 1_000_000).toFixed(1)} MB`,
      "Heavy pages are slow on mobile data. Compress images (WebP or AVIF), lazy-load videos, and remove unused scripts.",
    );
  }
  return out;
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
  run: ({ page, url, result }) => speedFindings(page, url, result),
};
