import { appendFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { bugList } from "../bugs.js";
import { issueKey } from "../group.js";
import { compareHistory, snapshotOf, testedOf } from "../history.js";
import { compareWithHuman, type HumanBug, type HumanList } from "../human-compare.js";
import { gateSevere, MANUAL_LABEL, splitManual } from "../manual-checks.js";
import { scanSite } from "../runner/scan.js";
import { crmSuite } from "../tester/crm-suite.js";
import { runAiTester } from "../tester/index.js";
import { rulesBrain } from "../tester/llm.js";
import type { CaseResult, PageInfo } from "../tester/types.js";
import type { Finding, Login, ManualCheck, ScanResult } from "../types.js";
import { startCrmSuiteSite } from "./crm-site.js";
import { APP_USER, startKnownBugSite } from "./site.js";

/*
 * The known-bug benchmark (Lucky, December 2026). The tool tests our own known-bug site, and the
 * scorecard says which planted bugs it found, which it missed, and which false alarms it raised on
 * the trap pages. It runs in the test suite (so on every push, in GitHub's checks) and from the
 * command line (npm run benchmark, or inside Docker: node dist/benchmark/cli.js), which keeps a
 * history so a change that loses a bug or adds a false alarm shows up straight away.
 */

export interface Planted {
  /** The page the bug is planted on. */
  page: string;
  name: string;
  /** Matches the bug's grouping key or the rule of one of its findings. */
  expect: RegExp;
  /** Found on any page (a broken link is reported on the page that links to it, or on the target). */
  anyPage?: boolean;
}

export interface Trap {
  page: string;
  name: string;
  /** A finding on this page that matches is a false alarm. */
  forbid: RegExp;
  /** Round 6 (known-good cases): any High or Critical bug on this page is a false alarm too. */
  severe?: boolean;
  /** Round 9: a site-wide check reports on whichever page it compared first, so any page counts. */
  anyPage?: boolean;
  /** Round 11: with anyPage, pages where the finding is a planted bug, not a false alarm. */
  except?: string[];
}

/** Round 6: the pages the AI tester runs on (rules only, forms really sent: it is our own site), in groups that share one run. */
export const TESTER_PAGES: string[][] = [["/phone-menu", "/book"], ["/late-form"], ["/spam-form"], ["/app/login"], ["/tools/merge-pdf", "/tools/remove-pages", "/tools/broken-merge"], ["/shop/widget"], ["/nav-dropdown", "/book-wizard"], ["/verify-form"], ["/search-bad", "/3d-mouse", "/controls-dead"], ["/search-good", "/3d-good"]];

export const PLANTED: Planted[] = [
  { page: "/terms", name: "\"I agree\" tick box covered by a bar on a phone", expect: /^(family:consent-agree|ui:consent-button-covered)$/ },
  { page: "/overlap", name: "Heading drawn over a paragraph", expect: /^(family:text-overlap|ui:text-overlap(-phone|-tablet)?)$/ },
  { page: "/labels", name: "Button label cut off with no \"…\"", expect: /^ui:text-cut-off$/ },
  { page: "/images", name: "Image with no alt text", expect: /^(axe:image-alt|missing-alt)$/ },
  { page: "/images", name: "Text with too little contrast", expect: /^(family:contrast|axe:color-contrast|low-contrast)$/ },
  { page: "/broken", name: "Link to a page that does not exist", expect: /^(broken-link|page-error-status)$/, anyPage: true },
  { page: "/script-error", name: "JavaScript error on load", expect: /^(js-exception|js-error|console-error|page-error)/ },
  { page: "/form", name: "Form fields with no name", expect: /^forms:unnamed-fields$/ },
  { page: "/spam", name: "Hidden spam links to other sites", expect: /^hack:hidden-links$/ },
  { page: "/slow", name: "Main picture appears after 3.5 s (LCP)", expect: /^(family:slow-load|perf:lcp)$/ },
  { page: "/offer", name: "Countdown that starts again on every visit", expect: /^dark:fake-timer$/ },
  // Round 8 (Lucky): a real CSP block, whose card must show the console message, the line and the hash.
  { page: "/csp-inline", name: "Inline script blocked by the site's own Content-Security-Policy", expect: /^csp-violation$/ },
  // Round 8 (Lucky: "Upload → Operation → Download → Check output"): a merge tool that drops a file.
  { page: "/tools/broken-merge", name: "Merge tool leaves out one of the 3 files (4 pages instead of 6)", expect: /^ai-tester:upload-convert$/ },
  // Round 11 (B13): a hidden file picker inside a label that Tab never reaches.
  { page: "/tools/broken-merge", name: "File picker cannot be reached with the keyboard", expect: /^ai-tester:tool-keyboard$/ },
  // Round 8 (Lucky: business-logic tests for shops): a cart that takes any coupon code.
  { page: "/shop/widget", name: "Cart accepts a made-up coupon code and takes 10% off", expect: /^ai-tester:cart-coupon$/ },
  // Round 9 (Lucky): values that look like code output (a whole price that says "₹NaN").
  { page: "/pricing", name: "Prices and a name show \"₹NaN\", \"$NaN\" and \"undefined undefined\"", expect: /^content:broken-value$/ },
  // Round 9 (Lucky: "Console and CSP errors are not reported"): a call blocked by the page's own connect-src.
  { page: "/csp-connect", name: "A tracking call blocked by the page's own CSP (connect-src), shown in the Console", expect: /^csp-violation$/ },
  // Round 10 (Lucky: "After Accept the cookie banner, then reload, capture the console, CSP violations and failed requests on every page").
  { page: "/consent-tags", name: "A tag that loads only after the cookie banner is accepted, blocked by the page's CSP (connect-src)", expect: /^csp-violation$/ },
  // Round 11 (Lucky A11: "missed bugs: HTTP 500, random typos, CLS, a huge page").
  { page: "/typos", name: "Random typos in the page text (servies, quailty, webistes, availble)", expect: /^content:misspelling$/ },
  { page: "/server-error", name: "A page that answers HTTP 500", expect: /^page-error-status$/ },
  { page: "/stats", name: "A data call the page makes answers HTTP 500", expect: /^server-error-response$/ },
  { page: "/jumpy", name: "A banner pushes the page down after it has drawn (CLS)", expect: /^perf:cls$/ },
  { page: "/huge", name: "A huge page: a 3.6 MB picture", expect: /^(heavy-page|family:slow-load)$/ },
  { page: "/huge", name: "A huge page: 6,000 elements", expect: /^(perf:dom-size|family:slow-load)$/ },
  // Round 12 (Lucky, the demo gallery runs): odd text in a search, a 3D view, every control of a page, a covering bar.
  { page: "/search-bad", name: "Search puts typed tags into the page as HTML, and a quote shows a raw database error", expect: /^ai-tester:search-hostile$/ },
  { page: "/3d-mouse", name: "A 3D view turns only with a mouse, and breaks (with errors, no message) when WebGL is off", expect: /^ai-tester:canvas-3d$/ },
  { page: "/controls-dead", name: "The \"Games\" category filter does nothing", expect: /^ai-tester:page-controls$/ },
  { page: "/gallery-sticky", name: "Buttons that get keyboard focus are hidden under a gallery bar that stays on screen", expect: /^a11y:focus-obscured$/ },
];

export const TRAPS: Trap[] = [
  { page: "/blog/security-story", name: "Article that quotes \"hacked by\" is not a defaced page", forbid: /^hack:defaced/ },
  { page: "/menu", name: "Dropdown menu links are not hidden spam links", forbid: /^hack:hidden-links$/ },
  { page: "/real-sale", name: "Countdown to a real date is not a fake timer", forbid: /^dark:fake-timer$/ },
  { page: "/ellipsis", name: "Text cut with \"…\" on purpose is not a cut-off label", forbid: /^ui:text-cut-off$/ },
  { page: "/strict-csp", name: "The tool's own checks cause no CSP violations", forbid: /csp-violation/ },
  { page: "/sticky-bar", name: "Page text scrolling under a fixed bar is not overlapping text", forbid: /^ui:text-overlap/ },
  { page: "/honeypot", name: "A honeypot and a disabled field are not unnamed fields", forbid: /^forms:unnamed-fields$/ },
  { page: "/contact-chat", name: "An \"I agree\" box behind a chat panel that opens on purpose is not covered", forbid: /^ui:consent-(button-covered|no-button)$/ },
  { page: "/insights/hiring-guide", name: "Article text that mentions accepting a policy is not a consent screen", forbid: /^ui:consent-/ },
  { page: "/outside", name: "A link that sends the browser to another site (a sign-in page) is not tested", forbid: /./ },
  // Round 6 (Lucky, December 2026): seven known-good cases, each a false alarm seen on a real site.
  { page: "/phone-menu", name: "Phone menu: a drawer that slides in, with \"WORK\" in capitals, works", forbid: /^ai-tester:main-menu$/, severe: true },
  { page: "/late-form", name: "Late-loading form: the fields appear after 2.5 s, behind a honeypot field", forbid: /^(ai-tester:contact-|forms:unnamed-fields$)/, severe: true },
  { page: "/spam-form", name: "Spam filter: blocking test text is a pass, blocking a made-up address is \"Could not test\"", forbid: /^ai-tester:contact-/, severe: true },
  { page: "/book", name: "Booking panel: \"Book a meeting\" opens date and time on the same page", forbid: /^ai-tester:book-meeting$/, severe: true },
  { page: "/carousel", name: "Carousel: slides off the side of a phone, inside a clipped slider", forbid: /^(layout:|ui:text-cut-off$|ui:text-overlap)/, severe: true },
  { page: "/privacy-notice", name: "Slow network: the privacy notice answers a browser at once, a direct request after 20 s", forbid: /^dpdp:notice-broken$/, severe: true },
  { page: "/busy", name: "Slow under load: slow only while many pages load at once, layout jump only on scroll", forbid: /^(perf:lcp|perf:cls|perf:ttfb|slow-page)$/, severe: true },
  // Round 7 (Lucky, December 2026): two more false alarms seen on real sites.
  { page: "/", name: "Cloudflare's own cookie (__cf_bm) and files (/cdn-cgi/) are not the site's bugs", forbid: /^(sec:cookie-flags|broken-resource|server-error-response|failed-request|console-error)$/ },
  // Round 11: the dictionary spelling check must not flag ordinary English (British or US) on any other page.
  { page: "/", anyPage: true, except: ["/typos"], name: "Ordinary English on the other pages is not a typo (only /typos has typos)", forbid: /^content:misspelling$/ },
  // Round 8 (Lucky: "Merge PDF and Remove pages work by hand"): the AI tester must finish both, with every error test.
  { page: "/tools/merge-pdf", name: "Merge PDF: 3 files, the button turns on after they are read; errors, slow server, retry and a double press handled", forbid: /^ai-tester:/, severe: true },
  { page: "/tools/remove-pages", name: "Remove pages: choose a page as the hint says, then download; errors, slow server, retry and a double press handled", forbid: /^ai-tester:/, severe: true },
  { page: "/shop/widget", name: "Shop: add to cart and checkout work, a quantity of -1 is refused", forbid: /^ai-tester:(cart-checkout|store-journey|cart-quantity)$/, severe: true },
  { page: "/app/login", name: "Wrong password: the message is a toast that disappears after 2 s", forbid: /^ai-tester:login-wrong-password$/, severe: true },
  // Round 9 (Lucky, December 2026): the false alarms seen on a real site, rebuilt.
  { page: "/", anyPage: true, name: "A number inside a file address (style.css?v=13d1e19071333190) is not a second phone number", forbid: /^seo:nap-phone-mismatch$/ },
  { page: "/lifecycle", name: "The words \"undefined\" and \"NaN\" inside sentences are not broken values", forbid: /^content:broken-value$/ },
  { page: "/privacy-notice", name: "A \"Privacy questions and grievances\" section with a Grievance Officer counts as the grievance officer", forbid: /^dpdp:notice-no-grievance$/ },
  { page: "/nav-dropdown", name: "Main menu with a dropdown (Services) and a Demo Panel link, and other links in the footer", forbid: /^ai-tester:main-menu$/, severe: true },
  { page: "/book-wizard", name: "Booking wizard (1 Contact, 2 Schedule, an email Verify button): the wizard opening is a pass", forbid: /^ai-tester:book-meeting$/, severe: true },
  { page: "/verify-form", name: "A form whose Send waits for an email code is \"Could not test (email verification needed)\", not a bug", forbid: /^ai-tester:/, severe: true },
  // Round 12 (Lucky, the demo gallery runs): the known-good versions, and what was wrongly reported there.
  { page: "/search-good", name: "A search that shows odd text safely (tags as text, long text cut, no errors)", forbid: /^ai-tester:search(-hostile|-nothing)?$/, severe: true },
  { page: "/3d-good", name: "A 3D view with a keyboard way and a message when WebGL is off", forbid: /^ai-tester:canvas-3d$/, severe: true },
  { page: "/gallery-3d", name: "A full-screen 3D showcase (two canvases, an app box, a side rail) has no pop-up and no covering bar", forbid: /^(ui:intrusive-popup|ui:sticky-cover|a11y:focus-obscured)$/ },
  { page: "/console-notices", name: "Harmless browser notices (vibrate blocked, a ResizeObserver loop, a deprecation) are not console errors", forbid: /^(console-error|js-error|js-exception)$/ },
  { page: "/seat-hold", name: "A seat hold that counts down from 5:00 with each new booking is not a fake countdown", forbid: /^dark:fake-timer$/, severe: true },
  { page: "/demo/watch-studio", name: "A noindex demo page: search advice (no description, no share tags) is information, not a bug", forbid: /^(seo:(?!noindex$)|geo:|aiseo:|ai-seo:|missing-meta|missing-title|meta-description|lighthouse:seo-)/ },
];

/** The checks the benchmark runs: the ones its planted bugs and traps are about. */
export const BENCHMARK_AGENTS = [
  "web.seo",
  "web.accessibility",
  "web.links",
  "web.js-errors",
  "web.forms",
  "sec.hacked",
  "ui.consent-gate",
  "ui.overlap",
  "ui.overlap-phone",
  "ui.cut-text",
  "ux.dark-patterns",
  "ux.fake-timer",
  "web.speed",
  "a11y.text-spacing",
  // Round 6: the carousel and the privacy notice cases.
  "ui.visual-layout",
  "india.dpdp",
  // Round 7: the Cloudflare case (its 403 file and its cookie must not be reported).
  "web.resources",
  "web.security-headers",
  // Round 9: broken values ("₹NaN") and the phone number in a CSS file's address.
  "web.content",
  "seo.local",
  // Round 10: console, CSP blocks and failed requests after the cookie banner is accepted, in a clean Chrome.
  "web.console-clean",
  // Round 11: random typos (the dictionary check).
  "content.spelling",
  // Round 12: bars and pop-ups on a phone, and buttons hidden under a bar when they get focus.
  "ui.cover",
  "a11y.keyboard",
];

export interface Scorecard {
  at: string;
  version?: string;
  planted: number;
  found: string[];
  missed: string[];
  traps: number;
  falseAlarms: { trap: string; finding: string }[];
  /** Round 6: what went to "Needs manual check" (not bugs, not false alarms), so a person can see it. */
  manual?: { page: string; title: string; kind: string }[];
  /** Round 7: the sign-in checks (a right password, then a wrong one twice, and the history after them). */
  checks?: Check[];
  /** Round 9: how many times the benchmark ran for this scorecard (repeat runs find flaky checks). */
  runs?: number;
  /** Round 9: results that changed between the repeat runs: a check that is not reliable yet. */
  flaky?: Flaky[];
  /** Round 9 (Lucky: "a human QA comparison per release"): the tool against a human tester's list for the same site. */
  human?: HumanScore;
  ms: number;
}

/** Round 9: one result that was not the same in every repeat run. */
export interface Flaky {
  what: string;
  /** "found in 2 of 3 runs", "passed 1, failed 2"... */
  seen: string;
}

/** Round 9: the tool's bugs against a human tester's list of the same site. */
export interface HumanScore {
  tester: string;
  both: number;
  /** The human found it, the tool did not (each line as the human wrote it). */
  onlyHuman: string[];
  /** The tool found it, the human did not list it (an extra find, or a false alarm to look at). */
  onlyTool: string[];
  human: number;
  tool: number;
}

/** One pass-or-fail check of the benchmark that is not a planted bug or a trap. */
export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/** Which planted bugs a test found, which it missed, and what it reported on the trap pages. Pure, for tests. */
export function scoreBenchmark(findings: Finding[]): Omit<Scorecard, "at" | "ms" | "version"> {
  const live = findings.filter((f) => f.severity !== "info");
  const hit = (p: Planted) => live.some((f) => (p.anyPage || pathOf(f.pageUrl) === p.page) && (p.expect.test(f.rule) || p.expect.test(issueKey(f))));
  const found = PLANTED.filter(hit).map((p) => `${p.page}: ${p.name}`);
  const missed = PLANTED.filter((p) => !hit(p)).map((p) => `${p.page}: ${p.name}`);
  const severe = (f: Finding) => f.severity === "high" || f.severity === "critical";
  const falseAlarms = TRAPS.flatMap((t) =>
    live
      .filter((f) => (t.anyPage ? t.forbid.test(f.rule) && !t.except?.includes(pathOf(f.pageUrl)) : pathOf(f.pageUrl) === t.page && (t.forbid.test(f.rule) || (t.severe && severe(f)))))
      .map((f) => ({ trap: `${t.page}: ${t.name}`, finding: `${f.title}${severe(f) ? ` (${f.severity})` : ""}` })),
  );
  return { planted: PLANTED.length, found, missed, traps: TRAPS.length, falseAlarms };
}

/** Round 6: the AI tester on the known-good pages, with GLV's rules only (the same result every time). */
async function testerFindings(base: string, dir: string, log?: (m: string) => void): Promise<{ findings: Finding[]; manual: ManualCheck[]; cases: CaseResult[] }> {
  const browser = await chromium.launch();
  const findings: Finding[] = [];
  const cases: CaseResult[] = [];
  try {
    for (const [i, group] of TESTER_PAGES.entries()) {
      const urls = group.map((p) => new URL(p, base).href);
      const { findings: got, report } = await runAiTester({
        startUrl: urls[0],
        urls,
        brain: rulesBrain,
        artifactsDir: path.join(dir, `tester-${i}`),
        workDir: path.join(dir, `tester-${i}-work`),
        log: log ?? (() => {}),
        maxPages: urls.length,
        sendForms: true,
        aiPlan: false,
        review: false,
        product: "website",
        browser,
      });
      for (const f of got) f.agent ??= "tool.ai-tester";
      findings.push(...got);
      cases.push(...report.cases);
    }
  } finally {
    await browser.close().catch(() => {});
  }
  // The same gate as a real test: no second method, or the tester could not act, means "Needs manual check".
  gateSevere(findings, (f) => f.agent === "tool.ai-tester");
  const manual = splitManual(findings);
  return { findings, manual, cases };
}

/**
 * Round 9 (Lucky: "the site has Services and Demo Panel, but the task lists only Work, Products,
 * About, Careers and Insights"): the main-menu task on /nav-dropdown must name the header's
 * dropdown and its Demo Panel link, and not the footer's links. Pure, for tests.
 */
export function menuCheck(cases: CaseResult[]): Check {
  const name = 'Menu read from the page: the main-menu task on /nav-dropdown names "Services" (a dropdown) and "Demo Panel", not the footer links';
  const c = cases.find((x) => x.kind === "main-menu" && pathOf(x.url) === "/nav-dropdown");
  if (!c) return { name, ok: false, detail: "No main-menu task ran on /nav-dropdown." };
  const said = `${c.title} ${c.actual} ${c.steps.map((s) => s.text).join(" ")}`;
  const missing = ["Services", "Demo Panel"].filter((w) => !said.includes(w));
  const footer = ["Careers", "Insights"].filter((w) => said.includes(w));
  const ok = !missing.length && !footer.length && c.status !== "failed";
  return {
    name,
    ok,
    detail: ok
      ? `The task (${c.status}) names Services and Demo Panel: ${c.title.slice(0, 160)}`
      : [missing.length ? `it does not name ${missing.join(" or ")}` : "", footer.length ? `it names the footer's ${footer.join(" and ")}` : "", c.status === "failed" ? `it failed: ${c.actual.slice(0, 160)}` : ""].filter(Boolean).join("; "),
  };
}

/**
 * Round 12 (Lucky 2: "?os=ios and ?os=android are one page"): the gallery's /apps page, opened with
 * three ?os= views, is one page in the count, with the other views marked as views of it. Pure, for tests.
 */
export function variantsCheck(result: Pick<ScanResult, "pages">): Check {
  const name = "One page, three views: /apps?os=ios, ?os=android and ?os=web count as one page, the others as its views";
  const apps = result.pages.filter((p) => pathOf(p.url) === "/apps");
  const main = apps.filter((p) => !p.variantOf);
  const views = apps.filter((p) => p.variantOf);
  const ok = main.length === 1 && views.length >= 1;
  return { name, ok, detail: `${apps.length} opening(s) of /apps: ${main.length} counted as the page, ${views.length} as its views (${apps.map((p) => new URL(p.url).search || "no parameters").join(", ")})` };
}

/** The two pages of the known-bug CRM the suite starts from (what the tester's explorer finds there). */
const crmPages = (url: string): PageInfo[] =>
  [
    { url: `${url}/leads`, title: "Leads · Demo CRM", heading: "Leads", kind: "list", purpose: "The list of leads", excerpt: "", components: [{ kind: "add-record", label: "Adds a record: + New lead", selector: "#new-lead" }] },
    { url: `${url}/dashboard`, title: "Dashboard · Demo CRM", heading: "Dashboard", kind: "dashboard", purpose: "Numbers about the leads", excerpt: "", components: [] },
  ] as unknown as PageInfo[];

/**
 * Round 9 (Lucky: "a CRM suite in test copy mode with clean-up"): the suite on a good copy of the
 * known-bug CRM (nothing may fail, nothing may be left behind) and on a copy with planted bugs
 * (duplicates allowed, no field rules, the stage change ignored, bulk delete removes every lead,
 * the dashboard 3 out). Pure, for tests.
 */
export function judgeCrm(good: { results: CaseResult[]; leftovers: string[]; before: number; after: number }, buggy: { results: CaseResult[]; leftovers: string[] }): Check[] {
  const st = (r: CaseResult[], id: string) => r.find((c) => c.id === id)?.status ?? "not run";
  const wrong = good.results.filter((c) => c.status === "failed");
  const planted: [string, string][] = [
    ["crm-dup", "the same email saved twice"],
    ["crm-rules", "no field rules"],
    ["crm-pipeline", "the stage change ignored"],
    ["crm-bulk", "bulk delete removes every lead"],
  ];
  const missed = planted.filter(([id]) => st(buggy.results, id) !== "failed");
  const dash = st(buggy.results, "crm-dashboard");
  return [
    {
      name: "CRM suite on a good test copy: nothing fails, and every test record is cleaned up",
      ok: !wrong.length && !good.leftovers.length && good.before === good.after && good.results.length > 0,
      detail: [
        `${good.results.length} checks: ${good.results.map((c) => `${c.id} ${c.status}`).join(", ")}`,
        wrong.length ? `FAILED on a good copy: ${wrong.map((c) => `${c.title} (${c.actual.slice(0, 120)})`).join("; ")}` : "",
        good.leftovers.length ? `left behind: ${good.leftovers.join(", ")}` : "",
        good.before !== good.after ? `the CRM had ${good.before} leads before and ${good.after} after` : "",
      ]
        .filter(Boolean)
        .join("; "),
    },
    {
      name: "CRM suite on a copy with planted bugs: finds duplicates, missing field rules, the ignored stage change and the bulk delete; the dashboard number is not passed",
      ok: !missed.length && dash !== "passed",
      detail: [
        planted.map(([id, what]) => `${what}: ${st(buggy.results, id)}`).join("; "),
        `dashboard 3 out: ${dash}`,
        missed.length ? `MISSED: ${missed.map(([, w]) => w).join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("; "),
    },
  ];
}

async function crmChecks(dir: string, log?: (m: string) => void): Promise<Check[]> {
  const browser = await chromium.launch();
  try {
    const run = async (bugs: boolean) => {
      const site = await startCrmSuiteSite(bugs);
      try {
        const before = site.leads().length;
        log?.(`Benchmark: CRM suite on the ${bugs ? "copy with planted bugs" : "good copy"}`);
        const r = await crmSuite({ browser, state: { cookies: [], origins: [] }, pages: crmPages(site.url), artifactsDir: path.join(dir, `crm-${bugs ? "bugs" : "good"}`), log: log ?? (() => {}) });
        return { ...r, before, after: site.leads().length };
      } finally {
        await site.close();
      }
    };
    const good = await run(false);
    const buggy = await run(true);
    return judgeCrm(good, buggy);
  } finally {
    await browser.close().catch(() => {});
  }
}

/*
 * Round 9 (Lucky: "a human QA comparison per release"). What a senior human tester wrote after
 * testing the known-bug site by hand, one bug per line with its page, in their own words. Each
 * release the tool's bugs are matched against it (the same matching as the report's "Compare with
 * a human tester" box): found by both, only by the human (the tool missed it), only by the tool.
 * The last three lines are things a person notices that the tool does not test: they show where a
 * human still adds value. A real tester's list for a release can replace it (benchmark --human file).
 */
export const HUMAN_QA: HumanList = {
  tester: "Senior QA (GLV's hand test of the known-bug site)",
  at: "2026-12-09",
  bugs: [
    { page: "/terms", text: "On a phone the bottom bar covers the I agree tick box" },
    { page: "/overlap", text: "Heading text overlaps the paragraph under it" },
    { page: "/labels", text: "Start your free trial button label is cut off" },
    { page: "/images", text: "Team image has no alt text" },
    { page: "/images", text: "Light grey text has too little contrast" },
    { page: "/broken", text: "Download our brochure link is broken (page not found)" },
    { page: "/script-error", text: "JavaScript error in the console when the page loads" },
    { page: "/form", text: "Contact form fields have no name attribute, nothing is sent" },
    { page: "/spam", text: "Hidden spam links to casino and pills sites" },
    { page: "/slow", text: "Gallery picture loads slowly, about 3.5 seconds" },
    { page: "/offer", text: "Offer countdown timer starts again on every visit (fake urgency)" },
    { page: "/csp-inline", text: "Console error: the order tracking script is blocked by the Content Security Policy" },
    { page: "/tools/broken-merge", text: "Merge tool leaves out a file: 4 pages instead of 6" },
    { page: "/shop/widget", text: "Cart accepts a made-up coupon code" },
    { page: "/pricing", text: "Prices show NaN and the name shows undefined undefined" },
    { page: "/csp-connect", text: "Console error: a call to another site blocked by the CSP connect-src rule" },
    { page: "/book", text: "The meeting panel has no way to close it once opened" },
    { page: "/carousel", text: "Carousel has no buttons to go back to a slide, only the timer" },
    { page: "/about", text: "About page says almost nothing about the team" },
  ],
};

/** Round 9: the tool's bugs for this run against a human tester's list. */
export function humanScore(result: ScanResult, list: HumanList = HUMAN_QA): HumanScore {
  const bugs = bugList({ id: "benchmark", result });
  const c = compareWithHuman(list, bugs);
  const line = (h: HumanBug) => `${h.page ? `${h.page}: ` : ""}${h.text}`;
  return {
    tester: c.tester,
    both: c.counts.both,
    onlyHuman: c.onlyHuman.map(line),
    onlyTool: c.onlyTool.map((b) => `${b.title} (${b.severity})`),
    human: c.counts.human,
    tool: c.counts.tool,
  };
}

/** Round 9: what one run saw, for spotting flaky checks across repeat runs. */
export interface RunSeen {
  card: Scorecard;
  /** "page rule" of every finding that is not info. */
  findings: string[];
  /** Each AI tester task's status, by "page: title". */
  tasks: Record<string, string>;
}

export function seenOf(card: Scorecard, findings: Finding[], cases: CaseResult[]): RunSeen {
  const live = findings.filter((f) => f.severity !== "info");
  return {
    card,
    findings: [...new Set(live.map((f) => `${pathOf(f.pageUrl)} ${f.rule}`))],
    tasks: Object.fromEntries(cases.map((c) => [`${pathOf(c.url)}: ${c.title}`, c.status])),
  };
}

/**
 * Round 9 (Lucky: "repeat runs to find flaky checks"): the scorecards of the same benchmark run
 * several times, merged. A planted bug counts as found only when every run found it, a false alarm
 * counts when any run raised it, and a sign-in or CRM check passes only when it passed every time.
 * Anything that changed between runs is listed as flaky. Pure, for tests.
 */
export function mergeRuns(runs: RunSeen[]): Scorecard {
  const n = runs.length;
  const first = runs[0].card;
  if (n === 1) return first;
  const flaky: Flaky[] = [];
  const count = (pick: (r: RunSeen) => string[]) => {
    const m = new Map<string, number>();
    for (const r of runs) for (const x of new Set(pick(r))) m.set(x, (m.get(x) ?? 0) + 1);
    return m;
  };
  const found = count((r) => r.card.found);
  for (const [x, k] of found) if (k < n) flaky.push({ what: `Planted bug ${x}`, seen: `found in ${k} of ${n} runs` });
  const fa = count((r) => r.card.falseAlarms.map((f) => `${f.trap} -> ${f.finding}`));
  for (const [x, k] of fa) if (k < n) flaky.push({ what: `False alarm ${x}`, seen: `raised in ${k} of ${n} runs` });
  const checks = new Map<string, boolean[]>();
  for (const r of runs) for (const c of r.card.checks ?? []) checks.set(c.name, [...(checks.get(c.name) ?? []), c.ok]);
  for (const [x, oks] of checks) if (oks.some(Boolean) && oks.some((o) => !o)) flaky.push({ what: `Check: ${x}`, seen: `passed ${oks.filter(Boolean).length}, failed ${oks.filter((o) => !o).length} of ${n} runs` });
  const live = count((r) => r.findings);
  for (const [x, k] of live) if (k < n) flaky.push({ what: `Finding ${x}`, seen: `reported in ${k} of ${n} runs` });
  const tasks = new Map<string, string[]>();
  for (const r of runs) for (const [t, st] of Object.entries(r.tasks)) tasks.set(t, [...(tasks.get(t) ?? []), st]);
  for (const [t, sts] of tasks) {
    if (new Set(sts).size < 2) continue;
    const by = [...new Set(sts)].map((s) => `${s} ${sts.filter((x) => x === s).length}`).join(", ");
    flaky.push({ what: `AI tester task ${t}`, seen: `${by} of ${n} runs` });
  }
  const allFound = [...found.entries()].filter(([, k]) => k === n).map(([x]) => x);
  const planted = first.planted;
  const order = (xs: string[]) => PLANTED.map((p) => `${p.page}: ${p.name}`).filter((x) => xs.includes(x));
  const falseAlarms = [...fa.keys()].map((x) => {
    const [trap, finding] = x.split(" -> ");
    return { trap, finding };
  });
  const mergedChecks = [...checks.entries()].map(([name, oks]) => {
    const last = runs.map((r) => r.card.checks?.find((c) => c.name === name)).filter(Boolean).at(-1)!;
    const bad = runs.map((r) => r.card.checks?.find((c) => c.name === name)).find((c) => c && !c.ok);
    return { name, ok: oks.every(Boolean), detail: (bad ?? last).detail };
  });
  return {
    ...first,
    at: runs.at(-1)!.card.at,
    planted,
    found: order(allFound),
    missed: PLANTED.map((p) => `${p.page}: ${p.name}`).filter((x) => !allFound.includes(x)),
    falseAlarms,
    ...(mergedChecks.length ? { checks: mergedChecks } : {}),
    runs: n,
    flaky,
    ms: runs.reduce((t, r) => t + r.card.ms, 0),
  };
}

/** The pages of the small signed-in app (/app/...) that only open once signed in. */
export const SIGNED_IN_PAGES = ["/app/home", "/app/reports"];

/** The pages a test really opened (not the sign-in page it was sent to instead). */
const openedPaths = (r: ScanResult) => r.pages.filter((p) => p.status !== null && p.status < 400).map((p) => pathOf(p.url));

/**
 * Round 7 (Lucky: "a wrong password must fail the first run and fail again on the re-test, with no
 * signed-in screens"). Three tests of the signed-in app, each in a fresh browser as a real test
 * and re-test are: the right password, then a wrong one, then the same wrong one again. Then the
 * history of the last test against the two before it must call nothing "Fixed" or "Came back":
 * the bug behind the login was not looked at again, so it is "Not re-tested".
 */
const said = (error = "") => {
  const m = /The page says: "([^"]+)"/.exec(error);
  return m ? `the site said "${m[1]}"` : error.slice(0, 140);
};

export function judgeSignIn(good: ScanResult, bad1: ScanResult, bad2: ScanResult): Check[] {
  const behind = (r: ScanResult) => openedPaths(r).filter((p) => SIGNED_IN_PAGES.includes(p));
  const claims = (r: ScanResult) => (r.notes ?? []).filter((n) => /Signed in as/i.test(n));
  const banner = (r: ScanResult) => (r.incomplete ?? []).some((n) => /^Sign-in failed: signed-in checks not run/.test(n));
  const wrong = (r: ScanResult, which: string): Check => {
    const problems = [
      ...(r.signIn?.ok === false ? [] : [r.signIn ? "it said the sign-in worked" : "it did not try to sign in"]),
      ...(behind(r).length ? [`it tested ${behind(r).join(", ")}, which only open once signed in`] : []),
      ...(r.screens?.length ? [`it showed ${r.screens.length} signed-in screen(s)`] : []),
      ...(claims(r).length ? [`it wrote "${claims(r)[0]}"`] : []),
      ...(banner(r) ? [] : ['no "Sign-in failed: signed-in checks not run" banner']),
    ];
    return {
      name: `Wrong password, ${which}: the sign-in fails and nothing behind the login is tested`,
      ok: problems.length === 0,
      detail: problems.length ? problems.join("; ") : `Sign-in failed (${said(r.signIn?.error)}); ${openedPaths(r).length} public page(s) tested, no signed-in screens.`,
    };
  };
  const checks: Check[] = [
    {
      name: "Right password: signs in and tests the pages behind the login",
      ok: good.signIn?.ok === true && behind(good).includes("/app/home"),
      detail: good.signIn?.ok ? `Signed in; tested ${behind(good).join(", ") || "no page behind the login"}.` : `Sign-in did not work: ${good.signIn?.error ?? "no sign-in was tried"}`,
    },
    wrong(bad1, "first test"),
    wrong(bad2, "re-test"),
  ];
  const run = (id: string, r: ScanResult, at: string) => ({ id, url: r.startUrl, createdAt: at, product: "website" as const, result: r });
  const [g, b1, b2] = [run("good", good, "2026-01-01T10:00:00Z"), run("bad1", bad1, "2026-01-01T11:00:00Z"), run("bad2", bad2, "2026-01-01T12:00:00Z")].map((x) => snapshotOf(x));
  const history = g && b1 && b2 ? compareHistory(b2.bugs, [b1, g], new Set(), new Set(), testedOf(bad2)) : null;
  const goodBugs = g?.bugs.filter((b) => (b.pages ?? []).some((p) => SIGNED_IN_PAGES.some((s) => p.includes(s)))).length ?? 0;
  checks.push({
    name: "History after the wrong-password re-test: nothing \"Fixed\" or \"Came back\", the signed-in pages say \"Not re-tested\"",
    ok: Boolean(history) && history!.counts.fixed === 0 && history!.counts.cameBack === 0 && (goodBugs === 0 || history!.counts.notRetested >= 1),
    detail: history ? `${history.counts.fixed} fixed, ${history.counts.cameBack} came back, ${history.counts.notRetested} not re-tested (${goodBugs} bug(s) behind the login in the first test).` : "No history to compare.",
  });
  return checks;
}

async function signInChecks(base: string, dir: string, log?: (m: string) => void): Promise<Check[]> {
  const login = (password: string): Login => ({ kind: "web", loginUrl: new URL("/app/login", base).href, username: APP_USER.email, password });
  const scan = (password: string, n: string) =>
    scanSite({ url: new URL("/app/home", base).href, maxPages: 4, agents: ["web.accessibility"], artifactsDir: path.join(dir, `signin-${n}`), login: login(password), onProgress: log });
  const good = await scan(APP_USER.password, "good");
  const bad1 = await scan("Wrong-Password-2026", "bad1");
  const bad2 = await scan("Wrong-Password-2026", "bad2");
  return judgeSignIn(good, bad1, bad2);
}

/** Runs the tool against the known-bug site and returns the scorecard (and the full result). */
export async function runBenchmark(opts: { log?: (m: string) => void; version?: string; tester?: boolean; signIn?: boolean; crm?: boolean; human?: HumanList } = {}): Promise<{ card: Scorecard; result: ScanResult; seen: RunSeen }> {
  const site = await startKnownBugSite();
  const dir = await mkdtemp(path.join(tmpdir(), "glv-benchmark-"));
  const before = { allow: process.env.ALLOW_PRIVATE_TARGETS, tools: process.env.DEFAULT_TOOLS };
  // Our own site on this machine: allowed for this test only, and no outside tools.
  process.env.ALLOW_PRIVATE_TARGETS = "1";
  process.env.DEFAULT_TOOLS = "none";
  const started = Date.now();
  try {
    const result = await scanSite({ url: site.url, maxPages: 90, agents: BENCHMARK_AGENTS, artifactsDir: dir, parallel: 4, onProgress: opts.log });
    const tester = opts.tester === false ? { findings: [], manual: [], cases: [] } : await testerFindings(site.url, dir, opts.log);
    const checks = opts.signIn === false ? [] : await signInChecks(site.url, dir, opts.log);
    if (opts.tester !== false) checks.push(menuCheck(tester.cases));
    checks.push(variantsCheck(result));
    if (opts.crm !== false) checks.push(...(await crmChecks(dir, opts.log)));
    result.findings.push(...tester.findings);
    const manual = [...(result.manual ?? []), ...tester.manual];
    if (manual.length) result.manual = manual;
    const card: Scorecard = {
      at: new Date().toISOString(),
      ...(opts.version ? { version: opts.version } : {}),
      ...scoreBenchmark(result.findings),
      manual: manual.map((m) => ({ page: pathOf(m.pageUrl), title: m.title, kind: m.kind })),
      ...(checks.length ? { checks } : {}),
      human: humanScore(result, opts.human),
      ms: Date.now() - started,
    };
    return { card, result, seen: seenOf(card, result.findings, tester.cases) };
  } finally {
    if (before.allow === undefined) delete process.env.ALLOW_PRIVATE_TARGETS;
    else process.env.ALLOW_PRIVATE_TARGETS = before.allow;
    if (before.tools === undefined) delete process.env.DEFAULT_TOOLS;
    else process.env.DEFAULT_TOOLS = before.tools;
    await site.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** Round 9: the benchmark run `n` times on fresh copies of the site, merged, with what changed between runs. */
export async function runRepeated(n: number, opts: Parameters<typeof runBenchmark>[0] = {}): Promise<Scorecard> {
  const runs: RunSeen[] = [];
  for (let i = 0; i < Math.max(1, n); i++) {
    opts.log?.(`Benchmark run ${i + 1} of ${n}`);
    runs.push((await runBenchmark(opts)).seen);
  }
  return mergeRuns(runs);
}

/** The benchmark's history file, one scorecard per line. */
export const historyFile = (dataDir: string) => path.join(dataDir, "benchmark-history.jsonl");

export async function readHistory(dataDir: string): Promise<Scorecard[]> {
  try {
    return (await readFile(historyFile(dataDir), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Scorecard);
  } catch {
    return [];
  }
}

export async function saveScorecard(dataDir: string, card: Scorecard): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await appendFile(historyFile(dataDir), JSON.stringify(card) + "\n");
}

/** What changed since the last run: bugs it stopped finding, and new false alarms. */
export function changes(card: Scorecard, previous?: Scorecard): { lost: string[]; gained: string[]; newFalse: string[]; goneFalse: string[] } {
  if (!previous) return { lost: [], gained: [], newFalse: [], goneFalse: [] };
  const fa = (c: Scorecard) => new Set(c.falseAlarms.map((x) => `${x.trap} -> ${x.finding}`));
  const [now, then] = [fa(card), fa(previous)];
  return {
    lost: card.missed.filter((m) => previous.found.includes(m)),
    gained: card.found.filter((m) => previous.missed.includes(m)),
    newFalse: [...now].filter((x) => !then.has(x)),
    goneFalse: [...then].filter((x) => !now.has(x)),
  };
}

/** The scorecard in plain lines, for the command line. */
export function describeCard(card: Scorecard, history: Scorecard[] = []): string {
  const prev = history.at(-1);
  const ch = changes(card, prev);
  const lines = [
    `Known-bug benchmark, ${new Date(card.at).toLocaleString("en-IN")}${card.version ? ` (version ${card.version})` : ""}, ${Math.round(card.ms / 1000)} s`,
    `Bugs found: ${card.found.length} of ${card.planted} planted · bugs missed: ${card.missed.length} · false alarms: ${card.falseAlarms.length} on ${card.traps} trap and known-good pages`,
    ...card.missed.map((m) => `  MISSED   ${m}`),
    ...card.falseAlarms.map((x) => `  FALSE    ${x.trap}: reported "${x.finding}"`),
  ];
  if (card.runs && card.runs > 1) {
    lines.push(`Repeat runs: ${card.runs}. A bug counts as found only if every run found it, and a false alarm counts if any run raised it.`);
    lines.push(card.flaky?.length ? `Flaky (changed between runs): ${card.flaky.length}` : "Flaky: none, every run gave the same results.");
    for (const f of card.flaky ?? []) lines.push(`  FLAKY    ${f.what}: ${f.seen}`);
  }
  if (card.checks?.length) {
    lines.push(`Other checks (sign-in, menu, CRM suite): ${card.checks.filter((c) => c.ok).length} of ${card.checks.length} passed`);
    for (const c of card.checks) lines.push(`  ${c.ok ? "PASS" : "FAIL"}     ${c.name}: ${c.detail}`);
  }
  if (card.manual?.length) {
    lines.push(`Needs manual check (not bugs, not false alarms): ${card.manual.length}`);
    for (const m of card.manual) lines.push(`  MANUAL   ${m.page}: ${m.title} (${MANUAL_LABEL[m.kind as keyof typeof MANUAL_LABEL] ?? m.kind})`);
  }
  if (card.human) {
    const h = card.human;
    lines.push(`Human QA comparison (${h.tester}): ${h.both} found by both · ${h.onlyHuman.length} only by the human (the tool missed them) · ${h.onlyTool.length} only by the tool`);
    for (const x of h.onlyHuman) lines.push(`  HUMAN ONLY  ${x}`);
    for (const x of h.onlyTool.slice(0, 12)) lines.push(`  TOOL ONLY   ${x}`);
    if (h.onlyTool.length > 12) lines.push(`  ... and ${h.onlyTool.length - 12} more found only by the tool`);
  }
  if (prev) {
    lines.push(`Since the last run (${new Date(prev.at).toLocaleString("en-IN")}): ${ch.lost.length} bug(s) no longer found, ${ch.gained.length} newly found, ${ch.newFalse.length} new false alarm(s), ${ch.goneFalse.length} false alarm(s) gone.`);
    for (const l of ch.lost) lines.push(`  LOST     ${l}`);
    for (const l of ch.newFalse) lines.push(`  NEW FALSE ALARM ${l}`);
  }
  const recent = [...history.slice(-4), card];
  if (recent.length > 1) lines.push(`Last ${recent.length} runs: ${recent.map((c) => `${c.found.length}/${c.planted} found, ${c.falseAlarms.length} false`).join(" · ")}`);
  return lines.join("\n");
}
