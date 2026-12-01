import type { Page } from "playwright";
import { finding } from "../../runner/finding.js";
import { WEB_PRODUCTS } from "../../products.js";
import type { Finding, PageResult } from "../../types.js";
import type { PageAgent } from "../types.js";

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

/**
 * Speed is measured while many pages load at once, which can slow the site down. So the slowest
 * pages are measured again, three times each, one page at a time, after the main test: a page that
 * is fast when measured alone is dropped (it was the test's own load), and the rest show the three
 * real numbers. Other speed findings say they were measured under load.
 */
export async function recheckSpeed(context: import("playwright").BrowserContext, findings: Finding[], parallel: number, log: (m: string) => void): Promise<void> {
  const timing = findings.filter((f) => f.rule in RECHECK);
  if (!timing.length) return;
  const num = (f: Finding) => Number(/([\d.]+) s/.exec(f.title)?.[1] ?? 0);
  const picked = new Set<Finding>();
  for (const rule of Object.keys(RECHECK)) for (const f of timing.filter((x) => x.rule === rule).sort((a, b) => num(b) - num(a)).slice(0, 3)) picked.add(f);
  log(`Measuring the ${picked.size} slowest page result(s) again, 3 times each, one page at a time`);
  const drop = new Set<Finding>();
  for (const f of picked) {
    const r = RECHECK[f.rule];
    const values: number[] = [];
    for (let i = 0; i < 3; i++) {
      const page = await context.newPage();
      try {
        await page.goto(f.pageUrl, { waitUntil: "load", timeout: 45_000 });
        await page.waitForTimeout(500);
        const m = await measure(page);
        if (m[r.key]) values.push(m[r.key]);
      } catch {
        /* a failed load is not a speed number */
      } finally {
        await page.close().catch(() => {});
      }
    }
    if (values.length < 2) continue;
    const mid = median(values);
    const over = values.filter((v) => v > r.limit).length;
    if (mid <= r.limit) {
      drop.add(f);
      log(`${f.pageUrl}: ${r.label} ${values.map(secs).join(", ")} when measured alone: fast enough, so the slow first number was the test's own load`);
      continue;
    }
    f.title = f.title.replace(/[\d.]+ s/, secs(mid));
    f.evidence = `${r.label} ${values.map(secs).join(", ")} (3 runs, one page at a time, after the main test; first measurement during the test: ${secs(num(f) * 1000)})`;
    f.reproduced = { tries: values.length, failed: over };
    f.confidence = over >= 2 ? "high" : "medium";
    f.expected = `Under ${secs(r.limit)}.`;
    f.actual = `${values.map(secs).join(", ")} in 3 runs (typical ${secs(mid)}).`;
    f.steps = [`Open ${f.pageUrl} in a fresh browser window`, `Time how long until ${r.key === "lcp" ? "the main picture or heading shows" : r.key === "ttfb" ? "the server starts sending the page" : "the page stops loading"} (Chrome DevTools > Performance, or PageSpeed Insights)`, "Repeat 3 times"];
  }
  for (const f of timing) {
    if (picked.has(f) || parallel <= 2) continue;
    f.detail += ` Measured while ${parallel} pages were tested at the same time, so this number may be higher than a visitor sees.`;
    f.confidence = "medium";
  }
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
