import { appendFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { issueKey } from "../group.js";
import { compareHistory, snapshotOf, testedOf } from "../history.js";
import { gateSevere, MANUAL_LABEL, splitManual } from "../manual-checks.js";
import { scanSite } from "../runner/scan.js";
import { runAiTester } from "../tester/index.js";
import { rulesBrain } from "../tester/llm.js";
import type { Finding, Login, ManualCheck, ScanResult } from "../types.js";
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
}

/** Round 6: the pages the AI tester runs on (rules only, forms really sent: it is our own site), in groups that share one run. */
export const TESTER_PAGES: string[][] = [["/phone-menu", "/book"], ["/late-form"], ["/spam-form"], ["/app/login"], ["/tools/merge-pdf", "/tools/remove-pages", "/tools/broken-merge"], ["/shop/widget"]];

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
  // Round 8 (Lucky: business-logic tests for shops): a cart that takes any coupon code.
  { page: "/shop/widget", name: "Cart accepts a made-up coupon code and takes 10% off", expect: /^ai-tester:cart-coupon$/ },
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
  { page: "/", name: "Cloudflare's own cookie (__cf_bm) and files (/cdn-cgi/) are not the site's bugs", forbid: /^(sec:cookie-flags|broken-resource|failed-request|console-error)$/ },
  // Round 8 (Lucky: "Merge PDF and Remove pages work by hand"): the AI tester must finish both, with every error test.
  { page: "/tools/merge-pdf", name: "Merge PDF: 3 files, the button turns on after they are read; errors, slow server, retry and a double press handled", forbid: /^ai-tester:/, severe: true },
  { page: "/tools/remove-pages", name: "Remove pages: choose a page as the hint says, then download; errors, slow server, retry and a double press handled", forbid: /^ai-tester:/, severe: true },
  { page: "/shop/widget", name: "Shop: add to cart and checkout work, a quantity of -1 is refused", forbid: /^ai-tester:(cart-checkout|cart-quantity)$/, severe: true },
  { page: "/app/login", name: "Wrong password: the message is a toast that disappears after 2 s", forbid: /^ai-tester:login-wrong-password$/, severe: true },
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
  ms: number;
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
      .filter((f) => pathOf(f.pageUrl) === t.page && (t.forbid.test(f.rule) || (t.severe && severe(f))))
      .map((f) => ({ trap: `${t.page}: ${t.name}`, finding: `${f.title}${severe(f) ? ` (${f.severity})` : ""}` })),
  );
  return { planted: PLANTED.length, found, missed, traps: TRAPS.length, falseAlarms };
}

/** Round 6: the AI tester on the known-good pages, with GLV's rules only (the same result every time). */
async function testerFindings(base: string, dir: string, log?: (m: string) => void): Promise<{ findings: Finding[]; manual: ManualCheck[] }> {
  const browser = await chromium.launch();
  const findings: Finding[] = [];
  try {
    for (const [i, group] of TESTER_PAGES.entries()) {
      const urls = group.map((p) => new URL(p, base).href);
      const { findings: got } = await runAiTester({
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
    }
  } finally {
    await browser.close().catch(() => {});
  }
  // The same gate as a real test: no second method, or the tester could not act, means "Needs manual check".
  gateSevere(findings, (f) => f.agent === "tool.ai-tester");
  const manual = splitManual(findings);
  return { findings, manual };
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
export async function runBenchmark(opts: { log?: (m: string) => void; version?: string; tester?: boolean; signIn?: boolean } = {}): Promise<{ card: Scorecard; result: ScanResult }> {
  const site = await startKnownBugSite();
  const dir = await mkdtemp(path.join(tmpdir(), "glv-benchmark-"));
  const before = { allow: process.env.ALLOW_PRIVATE_TARGETS, tools: process.env.DEFAULT_TOOLS };
  // Our own site on this machine: allowed for this test only, and no outside tools.
  process.env.ALLOW_PRIVATE_TARGETS = "1";
  process.env.DEFAULT_TOOLS = "none";
  const started = Date.now();
  try {
    const result = await scanSite({ url: site.url, maxPages: 45, agents: BENCHMARK_AGENTS, artifactsDir: dir, parallel: 4, onProgress: opts.log });
    const tester = opts.tester === false ? { findings: [], manual: [] } : await testerFindings(site.url, dir, opts.log);
    const checks = opts.signIn === false ? [] : await signInChecks(site.url, dir, opts.log);
    result.findings.push(...tester.findings);
    const manual = [...(result.manual ?? []), ...tester.manual];
    if (manual.length) result.manual = manual;
    const card: Scorecard = {
      at: new Date().toISOString(),
      ...(opts.version ? { version: opts.version } : {}),
      ...scoreBenchmark(result.findings),
      manual: manual.map((m) => ({ page: pathOf(m.pageUrl), title: m.title, kind: m.kind })),
      ...(checks.length ? { checks } : {}),
      ms: Date.now() - started,
    };
    return { card, result };
  } finally {
    if (before.allow === undefined) delete process.env.ALLOW_PRIVATE_TARGETS;
    else process.env.ALLOW_PRIVATE_TARGETS = before.allow;
    if (before.tools === undefined) delete process.env.DEFAULT_TOOLS;
    else process.env.DEFAULT_TOOLS = before.tools;
    await site.close();
    await rm(dir, { recursive: true, force: true });
  }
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
  if (card.checks?.length) {
    lines.push(`Sign-in checks: ${card.checks.filter((c) => c.ok).length} of ${card.checks.length} passed`);
    for (const c of card.checks) lines.push(`  ${c.ok ? "PASS" : "FAIL"}     ${c.name}: ${c.detail}`);
  }
  if (card.manual?.length) {
    lines.push(`Needs manual check (not bugs, not false alarms): ${card.manual.length}`);
    for (const m of card.manual) lines.push(`  MANUAL   ${m.page}: ${m.title} (${MANUAL_LABEL[m.kind as keyof typeof MANUAL_LABEL] ?? m.kind})`);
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
