import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bugList, bugsCsv, plainText } from "../src/bugs.js";
import { groupFindings, issueKey } from "../src/group.js";
import { checkOutcomes, classifyReason } from "../src/outcomes.js";
import { reportHtml } from "../src/report-html.js";
import { blockReason } from "../src/runner/scan.js";
import { isDemoPath } from "../src/runner/urls.js";
import { readTestssl } from "../src/tools/testssl.js";
import type { Finding, Issue, Run } from "../src/types.js";

/* Lucky's report steps (December 2026): each bug once, similar bugs joined, no false alarms,
 * check twice, four results, one bug format, a short report with an appendix, and a bug list
 * with CSV/JSON and "Mark as false alarm". */

const f = (over: Partial<Finding>): Finding => ({
  id: Math.random().toString(36).slice(2),
  category: "mobile",
  severity: "medium",
  title: "t",
  detail: "Something is wrong here and it matters to visitors.",
  pageUrl: "https://shop.test/",
  rule: "r",
  ...over,
});

const run = (findings: Finding[], extra: Partial<Run["result"] & object> = {}): Run => ({
  id: "run-2",
  projectId: "p1",
  url: "https://shop.test/",
  status: "done",
  createdAt: "2026-12-01T00:00:00Z",
  progress: [],
  result: { startUrl: "https://shop.test/", startedAt: "", finishedAt: "", pages: [{ url: "https://shop.test/", status: 200, title: "", loadMs: 1 }], findings, scores: { mobile: 80 }, overallScore: 80, ...extra },
});

const issue = (over: Partial<Issue>): Issue => ({
  id: "i1",
  key: "SHOP-1",
  projectId: "p1",
  fingerprint: "x",
  rule: "r",
  title: "t",
  detail: "d",
  category: "mobile",
  severity: "medium",
  status: "open",
  occurrences: [],
  firstSeenRunId: "run-1",
  lastSeenRunId: "run-2",
  firstSeenAt: "",
  lastSeenAt: "",
  updatedAt: "",
  history: [],
  ...over,
});

describe("report: each bug once, similar bugs joined", () => {
  it("joins the same bug reported by different checks and screen sizes into one, with every page", () => {
    const groups = groupFindings([
      f({ rule: "mobile-overflow", title: "Page scrolls sideways on phones", pageUrl: "https://shop.test/a" }),
      f({ rule: "ux:sideways", title: "The page scrolls sideways on a phone", pageUrl: "https://shop.test/b" }),
      f({ rule: "overlap", title: "Text over text (desktop)", pageUrl: "https://shop.test/a" }),
      f({ rule: "ui:text-overlap-tablet", title: "Text over text (tablet)", pageUrl: "https://shop.test/c" }),
      f({ rule: "ui:overlap-phone", title: "Text overlaps on phone", pageUrl: "https://shop.test/d" }),
    ]);
    assert.equal(groups.length, 2, groups.map((g) => g.first.title).join(" | "));
    const overlap = groups.find((g) => g.key === "family:text-overlap");
    assert.ok(overlap);
    assert.equal(overlap.pages.length, 3);
  });
});

describe("report: no false alarms", () => {
  it("skips demo files in /examples/ unless the test starts there", () => {
    assert.equal(isDemoPath("https://x.test/examples/chart.html", "https://x.test/"), true);
    assert.equal(isDemoPath("https://x.test/demo/", "https://x.test/"), true);
    assert.equal(isDemoPath("https://x.test/examples/chart.html", "https://x.test/examples/"), false);
    assert.equal(isDemoPath("https://x.test/blog/examples-of-good-design", "https://x.test/"), false);
  });

  it("says a firewall stopped the browser instead of 'Page failed to load'", () => {
    assert.match(blockReason(403, { server: "cloudflare" }, "<html>Attention Required! | Cloudflare</html>") ?? "", /Cloudflare/);
    assert.match(blockReason(503, { "cf-mitigated": "challenge" }, "") ?? "", /bot check/);
    assert.match(blockReason(403, { server: "Sucuri/Cloudproxy" }, "") ?? "", /Sucuri/);
    assert.equal(blockReason(500, { server: "nginx" }, "<h1>Internal Server Error</h1>"), null);
    assert.equal(blockReason(404, { server: "cloudflare" }, "Not found"), null);
  });

  it("keeps testssl's internal ids out of the titles", () => {
    const out = readTestssl([{ id: "DNS_CAArecord <hostCert#1>", severity: "LOW", finding: "--" }], "https://x/");
    assert.equal(out[0].title, "No CAA record limits who can issue certificates for this domain");
    assert.ok(!out[0].rule.includes("<"));
    assert.equal(plainText("Problem with cert_trust <hostCert#2> here (testssl.sh)"), "Problem with cert_trust here");
  });
});

describe("report: four results only", () => {
  it("sorts every check into passed, failed, could not test or not applicable", () => {
    const o = checkOutcomes({
      pages: [{ url: "https://x/p", status: 403, title: "", loadMs: null, blocked: "Cloudflare showed a bot check to the test browser" }],
      agentStats: [
        { id: "a", name: "Alt text", findings: 2, ms: 1, errors: 0 },
        { id: "b", name: "Titles", findings: 0, ms: 1, errors: 0 },
        { id: "c", name: "Search snippets", findings: 0, ms: 0, errors: 0, skipped: "Left out while signed in: private pages are not meant for search engines." },
        { id: "d", name: "Session", findings: 0, ms: 0, errors: 0, skipped: "Needs a saved login: add one on the project page to test the pages behind it." },
      ],
      tools: [{ id: "zap", name: "ZAP", status: "untested", ms: 0, findings: 0, untested: "ZAP did not answer in time." }],
    });
    assert.deepEqual(o.counts, { passed: 1, failed: 1, "could-not-test": 3, "not-connected": 0, "not-applicable": 1 });
    assert.equal(classifyReason("This site has no shop, so there is nothing to check."), "not-applicable");
    assert.equal(classifyReason("Stopped with an error every time: timeout"), "could-not-test");
  });
});

describe("report: one bug format, short report, bug list", () => {
  const findings = [
    f({ rule: "ai-tester:upload-convert", category: "functional", severity: "critical", title: "Upload and convert: failed", steps: ["Open the converter", "Upload 3 pictures", "Press Convert"], expected: "A 3-page PDF", actual: "A 2-page PDF in the wrong order", screenshot: "tool-ai-tester-c1-s3.jpg" }),
    f({ rule: "missing-alt", category: "accessibility", severity: "low", title: "Image has no alt text", pageUrl: "https://shop.test/a" }),
    f({ rule: "missing-alt", category: "accessibility", severity: "low", title: "Image has no alt text", pageUrl: "https://shop.test/b" }),
    f({ rule: "sec:whatever", category: "security", severity: "high", title: "=HYPERLINK(\"http://evil\")", detail: "Set-Cookie: sid=abcdefghijklmnopqrstuvwxyz; Path=/; HttpOnly; is sent without Secure." }),
  ];
  it("gives every bug where, steps, expected and actual, and how to fix", () => {
    const bugs = bugList(run(findings));
    assert.equal(bugs.length, 3);
    assert.equal(bugs[0].severity, "critical");
    assert.deepEqual(bugs[0].steps, ["Open the converter", "Upload 3 pictures", "Press Convert"]);
    const alt = bugs.find((b) => b.title === "Image has no alt text");
    assert.ok(alt);
    assert.equal(alt.pages.length, 2);
    assert.ok(alt.steps.length >= 1 && alt.expected && alt.actual && alt.fix);
    assert.ok(!bugs.some((b) => /sid=abcdef/.test(b.why + b.actual)), "cookie code stays out of the report");
  });

  it("leaves out bugs marked as a false alarm, and marks New, Still open, Came back and Fixed against earlier tests", () => {
    const r = run(findings);
    const keys = [findings[0], findings[1], findings[3]].map((x) => issueKey(x));
    const issues = [
      issue({ id: "i1", key: "SHOP-1", fingerprint: keys[0], firstSeenRunId: "run-2" }),
      issue({ id: "i2", key: "SHOP-2", fingerprint: keys[1], status: "false_alarm" }),
      issue({ id: "i3", key: "SHOP-3", fingerprint: keys[2], status: "reopened" }),
    ];
    // The last two tests had the security bug; the middle one also had a bug that is gone now; the
    // oldest had the AI tester's bug. Round 7 (Lucky): "Fixed" and "Came back" need 2 clean tests.
    const last = run([findings[3]]);
    const mid = run([findings[3], f({ rule: "gone", title: "A bug that was fixed" })]);
    const older = run([findings[0]]);
    const bugs = bugList(r, issues, [last, mid, older]);
    assert.equal(bugs.length, 2);
    assert.equal(bugs.find((b) => b.ref === "SHOP-1")?.change, "came-back");
    assert.equal(bugs.find((b) => b.ref === "SHOP-3")?.change, "still");
    const html = reportHtml(r, "Shop", "GLV", { issues, earlier: [last, mid, older] });
    // Round 6: a false alarm is not a bug. It is only named once, in the "False alarm" line, with
    // its reason, never in the bug sections or as "Fixed".
    assert.equal(html.split("Image has no alt text").length - 1, 1, "named once");
    assert.match(html, /Removed \(1\): marked as a false alarm by your team and left out:<\/b> Image has no alt text/);
    assert.ok(!/Fixed since the last test[^<]*<\/b>[^<]*Image has no alt text/.test(html));
    assert.ok(html.includes("Came back"));
    assert.ok(html.includes("Still open"));
    assert.ok(html.includes("Fixed since the last test"));
    assert.ok(html.includes("A bug that was fixed"));
    assert.match(html, /0 new<\/b>, <b>1 still open<\/b>, <b>1 came back<\/b>, <b>1 fixed<\/b>/);
  });

  it("says first test of the site, with no New tags, when there is no earlier test", () => {
    const bugs = bugList(run(findings));
    assert.ok(bugs.every((b) => b.change === undefined));
    assert.ok(reportHtml(run(findings), "Shop", "GLV").includes("first test of this site"));
  });

  it("writes a CSV that Jira and Linear import, safe from spreadsheet formulas", () => {
    const csv = bugsCsv(bugList(run(findings)));
    const lines = csv.split("\r\n");
    assert.ok(lines[0].startsWith("Summary,Description,Priority"));
    assert.ok(csv.includes("'=HYPERLINK"), "a title starting with = is kept as text");
    assert.ok(csv.includes("Highest"));
    assert.ok(csv.includes("quick-win") || csv.includes("glv-test"));
  });

  it("puts the score explanation, bugs by severity, top 5 and what was not tested on the first page", () => {
    const html = reportHtml(run(findings, { agentStats: [{ id: "z", name: "ZAP", findings: 0, ms: 0, errors: 0, untested: "ZAP did not answer in time." }] }), "Shop", "GLV");
    const firstPage = html.split('class="page"')[0];
    for (const s of ["How the score works", "Bugs found", "Fix these 5 first", "What was not tested", "ZAP did not answer in time."]) assert.ok(firstPage.includes(s), s);
    assert.ok(html.includes("Critical and High bugs"));
    // Round 11 (Lucky A15), round 12 (Lucky 18): the top 15 bugs, then the rest counted by area.
    assert.ok(html.includes("Other bugs") || html.includes("The other bugs of the top 15"));
    assert.ok(html.includes("Quick win") || html.includes("under 30 min") || html.includes("a few hours"));
  });
});

/* Lucky's second round (1 December 2026, afternoon). */
import { defacement } from "../src/agents/web/hacked.js";
import { compareRuns, effectiveScore } from "../src/bugs.js";
import { topFixes } from "../src/priority.js";
import { scoreFindings } from "../src/runner/score.js";

describe("round 2: defacement needs real signs", () => {
  it("ignores defacer-like words inside an article and 'owned by' anywhere", () => {
    assert.equal(defacement({ title: "Choose a CRM path", outsideArticle: "Home Blog Contact", words: 1800, hasArticle: true }), null);
    assert.equal(defacement({ title: "Pricing", outsideArticle: "The brand is owned by GLV Infotech. Contact us.", words: 900, hasArticle: false }), null);
  });
  it("is Critical only when the title changed or the content was replaced, else High 'needs a manual check'", () => {
    assert.equal(defacement({ title: "Hacked by Xyz", outsideArticle: "", words: 40, hasArticle: false })?.level, "defaced");
    assert.equal(defacement({ title: "Home", outsideArticle: "HACKED BY xyz greetz to all", words: 12, hasArticle: false })?.level, "defaced");
    const unsure = defacement({ title: "Home", outsideArticle: `${"word ".repeat(400)} hacked by someone ${"word ".repeat(50)}`, words: 460, hasArticle: false });
    assert.equal(unsure?.level, "check");
    assert.match(unsure?.text ?? "", /hacked by someone/);
  });
});

describe("round 2: the score cap", () => {
  const cats = ["functional", "security", "accessibility", "seo"] as const;
  const page = (n: number) => `https://shop.test/${n}`;
  it("no bugs gives 100", () => assert.equal(scoreFindings([], 10, [...cats]).overallScore, 100));
  it("only Low bugs stays above 90", () => {
    const s = scoreFindings([f({ category: "seo", severity: "low", rule: "a" }), f({ category: "functional", severity: "low", rule: "b" })], 10, [...cats]);
    assert.ok(s.overallScore > 90, String(s.overallScore));
    assert.equal(s.cap, undefined);
  });
  it("one verified Critical caps at 69 and says what the real score was", () => {
    const crit = f({ category: "security", severity: "critical", rule: "sec:no-https", title: "Page is served over plain HTTP", pageUrl: page(1) });
    const s = scoreFindings([crit], 10, [...cats]);
    assert.ok(s.overallScore <= 69);
    assert.ok(s.cap && s.cap.score > 69, JSON.stringify(s.cap));
    assert.deepEqual(s.cap?.by, ["Page is served over plain HTTP"]);
    const without = scoreFindings([], 10, [...cats]);
    assert.equal(without.overallScore, 100);
  });
  it("a Critical the test is not sure of never caps", () => {
    const s = scoreFindings([f({ category: "security", severity: "critical", rule: "hack:defaced", confidence: "low" })], 10, [...cats]);
    assert.ok(s.overallScore > 69, String(s.overallScore));
    assert.equal(s.cap, undefined);
  });
  it("marking the Critical as a false alarm gives the real score back", () => {
    const crit = f({ category: "security", severity: "critical", rule: "hack:defaced", title: "The page looks defaced" });
    const r = run([crit, f({ category: "seo", severity: "low", rule: "x" })]);
    r.result!.scores = { security: 75, seo: 99 };
    r.result!.overallScore = 69;
    r.result!.cap = { score: 87, by: ["The page looks defaced"] };
    const e = effectiveScore(r, [issue({ fingerprint: issueKey(crit), status: "false_alarm" })]);
    assert.ok(e.overall > 69, String(e.overall));
    assert.equal(e.cap, undefined);
  });
});

describe("round 2: one root cause, one bug", () => {
  it("joins the I agree, lookalike, CAA, CSP and weak TLS findings", () => {
    const groups = groupFindings([
      f({ rule: "ui:consent-no-button", title: "No I agree button on phone" }),
      f({ rule: "ui:consent-button-covered", title: "I agree button is covered" }),
      f({ rule: "ui:consent-gate", title: "Consent gate blocks the page" }),
      f({ rule: "lookalike:registered", title: "glvinfotech.co looks like glvinfotechsolutions.com and is registered" }),
      f({ rule: "lookalike:registered", title: "glv-infotech.com looks like glvinfotechsolutions.com and is registered" }),
      f({ rule: "testssl:DNS_CAArecord", title: "No CAA record limits who can issue certificates for this domain" }),
      f({ rule: "dns:no-caa", title: "No CAA record" }),
      f({ rule: "sec:csp-weak", title: "The Content-Security-Policy is weak (3 problems)" }),
      f({ rule: "zap:10038", title: "Content Security Policy (CSP) Header Not Set" }),
      f({ rule: "testssl:cipherlist_OBSOLETED", title: "The server offers obsolete CBC ciphers" }),
      f({ rule: "testssl:FS_TLS12_sig_algs", title: "HTTPS setup: FS TLS12 sig algs" }),
      f({ rule: "testssl:LUCKY13", title: "Possible LUCKY13 weakness" }),
      f({ rule: "testssl:BREACH", title: "Possible BREACH weakness" }),
      f({ rule: "testssl:TLS_session_ticket", title: "session ticket" }),
      f({ rule: "csp-violation", title: "2 Content-Security-Policy violation(s)" }),
    ]);
    assert.deepEqual(groups.map((g) => g.key).sort(), ["csp-violation|# content-security-policy violation(s)", "family:email-dns", "family:consent-agree", "family:csp", "family:lookalike", "family:weak-tls"].sort());
  });
});

describe("round 2: real bug cards and ranking", () => {
  it("shows typical and worst instead of only the worst page's number", () => {
    const bugs = bugList(run([4.1, 3.9, 14.7, 4.0].map((s, i) => f({ rule: "perf:lcp", category: "performance", title: `Main content takes ${s} s to appear (LCP)`, pageUrl: `https://shop.test/${i}` }))));
    assert.equal(bugs[0].title, "Pages load slowly: main content takes typical 4.1 s, worst 14.7 s to appear");
    assert.equal(bugs[0].expected, "The main content appears within 2.5 s.");
  });
  it("gives every bug an expected result, never a generic one, and real steps", () => {
    const [b] = bugList(run([f({ rule: "some:rare-rule", title: "Something odd", evidence: "div.hero > img (1200 x 4000)" })]));
    assert.ok(b.expected && !/works as it should|as expected/i.test(b.expected), b.expected);
    assert.ok(!b.steps.join(" ").includes("Look for this"));
    assert.match(b.steps[1], /div\.hero/);
  });
  it("puts a blocker on one page above a Medium bug on 200 pages", () => {
    const many = Array.from({ length: 200 }, (_, i) => f({ rule: "forms:unnamed-fields", severity: "medium", title: "4 form field(s) have no name", pageUrl: `https://shop.test/p${i}` }));
    const top = topFixes(groupFindings([...many, f({ rule: "ui:consent-button-covered", severity: "high", title: "I agree button is covered", pageUrl: "https://shop.test/terms" })]));
    assert.equal(top[0].group.key, "family:consent-agree");
  });
  it("matches bugs by key across tests: new, still open, came back, fixed", () => {
    const a = f({ rule: "a", title: "A" });
    const b = f({ rule: "b", title: "B" });
    const c = f({ rule: "c", title: "C" });
    const d = f({ rule: "d", title: "D" });
    // Round 7 (Lucky): C counts as fixed, and D as back, only after 2 clean tests in a row.
    const once = compareRuns(run([a, b, d]), [run([a, c]), run([d])]);
    assert.deepEqual(once?.counts, { new: 1, newPage: 0, still: 2, cameBack: 0, fixed: 0, notFound: 1, notRetested: 0, falseAlarms: 0, unsure: 0, corrected: 0 });
    const cmp = compareRuns(run([a, b, d]), [run([a]), run([a, c]), run([d])]);
    assert.deepEqual(cmp?.counts, { new: 1, newPage: 0, still: 1, cameBack: 1, fixed: 1, notFound: 0, notRetested: 0, falseAlarms: 0, unsure: 0, corrected: 0 });
    assert.equal(cmp?.change.get(issueKey(d)), "came-back");
  });
  it("cleans testssl's '--' out of titles and details", () => {
    const [x] = readTestssl([{ id: "cert_crlDistributionPoints", severity: "LOW", finding: "--" }], "https://x/");
    assert.ok(!/--|testssl\.sh: \./.test(`${x.title} ${x.detail}`), `${x.title} | ${x.detail}`);
  });
});

/* Lucky's third round (2 December 2026). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bugId, compareHistory, snapshotOf, templateOf } from "../src/history.js";
import { openDatabase, RunStore } from "../src/store.js";
import { recheckPlan } from "../src/agents/web/speed.js";
import { notConnectedWhy } from "../src/outcomes.js";
import { partialAreas, splitFix } from "../src/bugs.js";
import { appendixHtml } from "../src/report-html.js";
import { changes, PLANTED, scoreBenchmark, TRAPS } from "../src/benchmark/index.js";

describe("round 3, 1: stable bug IDs and run history", () => {
  it("names a bug by rule, page template and element, so measured numbers and page samples never change its ID", () => {
    assert.equal(templateOf("https://x.test/insights/a-post?x=1"), "/insights/*");
    assert.equal(templateOf("https://x.test/"), "/");
    assert.equal(templateOf("https://x.test/contact?contact=chat"), "/contact");
    const a = groupFindings([f({ rule: "ui:text-cut-off", title: "4 labels are cut off on a phone", pageUrl: "https://x.test/insights/one", evidence: "button.cta \"Start\"" })])[0];
    const b = groupFindings([f({ rule: "ui:text-cut-off", title: "1 label is cut off on a phone", pageUrl: "https://x.test/insights/two", evidence: "button.cta \"Start\"" })])[0];
    assert.equal(bugId(a), bugId(b));
    assert.match(bugId(a), /^B-[0-9A-F]{6}$/);
  });
  it("matches bugs across a version that grouped or worded them differently: still open, not new", () => {
    const before = run(["cipherlist_OBSOLETED", "LUCKY13", "BREACH"].map((id) => f({ rule: `testssl:${id}`, title: `HTTPS setting ${id}`, severity: "low" })));
    // Today the same three lines are one "weak TLS" bug.
    const now = run([f({ rule: "testssl:LUCKY13", title: "Possible LUCKY13 weakness", severity: "low" }), f({ rule: "testssl:BREACH", title: "Possible BREACH weakness", severity: "low" })]);
    const cmp = compareRuns(now, [before]);
    assert.deepEqual(cmp?.counts, { new: 0, newPage: 0, still: 1, cameBack: 0, fixed: 0, notFound: 0, notRetested: 0, falseAlarms: 0, unsure: 0, corrected: 0 });
  });
  it("keeps the history of a site when its project (and its tests) are deleted", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "glv-hist-"));
    try {
      const runs = new RunStore(openDatabase(dir));
      const old = { ...run([f({ rule: "a", title: "A" }), f({ rule: "b", title: "B" })]), id: "old", projectId: "gone", createdAt: "2026-12-01T00:00:00Z" };
      runs.save(old);
      runs.deleteForProject("gone");
      const now = { ...run([f({ rule: "a", title: "A" }), f({ rule: "c", title: "C" })]), id: "new", projectId: "p2", createdAt: "2026-12-02T00:00:00Z" };
      runs.save(now);
      const hist = runs.siteHistory(now);
      assert.equal(hist.length, 1);
      const cmp = compareRuns(now, hist);
      // Round 7: B is gone after one clean test: "Not found this time", fixed after the next one.
      assert.deepEqual(cmp?.counts, { new: 1, newPage: 0, still: 1, cameBack: 0, fixed: 0, notFound: 1, notRetested: 0, falseAlarms: 0, unsure: 0, corrected: 0 });
      assert.equal(snapshotOf(now)?.host, "shop.test");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("leaves false alarms out of both sides", () => {
    const g = groupFindings([f({ rule: "a", title: "A" })]).map((x) => ({ id: bugId(x), key: x.key, title: "A", severity: "medium" as const, rules: ["a@/"] }));
    assert.equal(compareHistory(g, [{ runId: "r", at: "", host: "", product: "", bugs: g }], new Set([g[0].key]))?.counts.still, 0);
  });
});

describe("round 3, 2: speed measured alone, median of 3", () => {
  it("measures the worst page and one page of each template again", () => {
    const plan = recheckPlan([
      { rule: "perf:lcp", title: "Main content takes 9.0 s to appear (LCP)", pageUrl: "https://x.test/insights/a" },
      { rule: "perf:lcp", title: "Main content takes 19.1 s to appear (LCP)", pageUrl: "https://x.test/insights/b" },
      { rule: "perf:lcp", title: "Main content takes 8.0 s to appear (LCP)", pageUrl: "https://x.test/services/c" },
      { rule: "perf:lcp", title: "Main content takes 7.0 s to appear (LCP)", pageUrl: "https://x.test/" },
    ]);
    // The worst page and one page of each template first, then (round 4) the slowest others, up to the sample size.
    assert.deepEqual(plan.slice(0, 3), ["https://x.test/insights/b", "https://x.test/services/c", "https://x.test/"]);
    assert.deepEqual(plan.slice(3), ["https://x.test/insights/a"]);
  });
  it("leads with the median measured alone, and keeps title and steps the same number", () => {
    const alone = f({ rule: "perf:lcp", category: "performance", severity: "high", title: "Main content takes 4.5 s to appear (LCP)", pageUrl: "https://x.test/", measure: { values: [4400, 4500, 4700], median: 4500, limit: 2500, alone: true }, steps: ["Open https://x.test/", "Time it", "Repeat 3 times and take the middle number: 4.5 s here"], expected: "The main content shows within 2.5 s." });
    const loaded = [9.0, 19.1, 8.7].map((s, i) => f({ rule: "perf:lcp", category: "performance", severity: "high", title: `Main content takes ${s} s to appear (LCP)`, pageUrl: `https://x.test/insights/${i}`, underLoad: true }));
    const [b] = bugList(run([alone, ...loaded]));
    assert.equal(b.title, "Pages load slowly: main content takes 4.5 s to appear");
    assert.match(b.steps.join(" "), /4\.5 s/);
    assert.ok(!/9\.0 s/.test(b.title));
    assert.match(b.actual, /4\.4 s, 4\.5 s, 4\.7 s/);
    assert.match(b.actual, /measured under load/);
  });
});

describe("round 3, 4: optional connections are not connected, not 'could not test'", () => {
  it("classifies missing connections and permissions as optional, and counts a check listed twice once", () => {
    const o = checkOutcomes({
      pages: [],
      agentStats: [{ id: "m", name: "Allowed HTTP methods", findings: 0, ms: 0, errors: 0, category: "security", untested: "Changes data, so it runs only with consent. No permission from the client for checks that change data." }],
      tools: [
        { id: "conn-ssh", name: "Server checks over SSH", status: "untested", ms: 0, findings: 0, untested: "Not connected (optional): this project has no SSH connection with checks on. Add one on the project's Connections tab." },
        { id: "conn-ssh", name: "Server checks over SSH", status: "untested", ms: 0, findings: 0, untested: "Not connected (optional): this project has no SSH connection with checks on. Add one on the project's Connections tab." },
        { id: "zap", name: "ZAP", status: "untested", ms: 0, findings: 0, untested: "ZAP did not answer in time." },
      ],
    });
    assert.equal(o.counts["not-connected"], 2);
    assert.equal(o.counts["could-not-test"], 1);
    assert.equal(o.list.filter((x) => x.name === "Server checks over SSH").length, 1);
    assert.match(notConnectedWhy("this project has no SSH connection"), /Optional: runs when the project has an SSH connection/);
    assert.equal(partialAreas({ agentStats: [{ id: "m", name: "m", findings: 0, ms: 0, errors: 0, category: "security", untested: "No permission from the client for checks that change data." }] }).size, 0);
  });
  it("never writes 'has no an' or a name twice in the report", () => {
    const r = run([f({ rule: "x", title: "X" })], {
      tools: [
        { id: "conn-ssh", name: "Server checks over SSH", status: "untested", ms: 0, findings: 0, untested: "Not connected (optional): this project has no SSH connection with checks on. Add one on the project's Connections tab." },
        { id: "conn-ssh", name: "Server checks over SSH", status: "untested", ms: 0, findings: 0, untested: "Not connected (optional): this project has no SSH connection with checks on. Add one on the project's Connections tab." },
      ],
    });
    const html = reportHtml(r, "Shop", "GLV");
    assert.ok(!/has no an\b/.test(html));
    assert.ok(!html.includes("Server checks over SSH, Server checks over SSH"));
    assert.match(html, /Not connected, optional \(1\)/);
    assert.ok(!html.includes("(partial)"));
  });
});

describe("round 3, 5 and 6: one card format, clean text", () => {
  it("gives the countdown and the privacy notice bugs real steps, expected and actual", () => {
    const bugs = bugList(
      run([
        f({ rule: "dark:fake-timer", severity: "high", title: "The countdown starts again on every visit", pageUrl: "https://x.test/services/mobile-apps", evidence: "First visit: 581s left\nReload 4s later: 581s left" }),
        f({ rule: "dpdp:no-grievance", severity: "high", title: "Privacy notice does not explain a grievance officer or Data Protection Officer with contact details", pageUrl: "https://x.test/privacy" }),
      ]),
    );
    const timer = bugs.find((b) => b.title.startsWith("The countdown"))!;
    assert.match(timer.steps.join(" "), /Reload the page/);
    assert.match(timer.expected, /real end time/);
    assert.match(timer.measured ?? "", /581s left/);
    const dpdp = bugs.find((b) => b.title.startsWith("Privacy notice"))!;
    assert.equal(dpdp.expected, "Privacy notice explains a grievance officer or Data Protection Officer with contact details.");
    assert.match(dpdp.actual, /\/privacy/);
    assert.ok(dpdp.steps.length >= 2);
  });
  it("takes ZAP's 'How to fix:' and rule numbers out of the description, and links out of Lighthouse text", () => {
    const zap = splitFix("The server has responded with a redirect that seems to provide a large response. How to fix: Ensure that no sensitive information is leaked via redirect responses. (CWE-201, OWASP ZAP rule 10044)");
    assert.ok(!/How to fix|CWE|ZAP rule/.test(zap.about), zap.about);
    assert.equal(zap.fix, "Ensure that no sensitive information is leaked via redirect responses.");
    const lh = plainText("Sum of all time periods between FCP and Time to Interactive. Learn more about the Total Blocking Time metric (https://developer.chrome.com/docs/lighthouse/performance/lighthouse-total-blocking-time/).");
    assert.equal(lh, "Sum of all time periods between FCP and Time to Interactive.");
    const [b] = bugList(run([f({ rule: "zap:10044", severity: "low", category: "security", title: "Big Redirect Detected (Potential Sensitive Information Leak)", detail: "The server has responded with a redirect that seems to provide a large response. How to fix: Ensure that no sensitive information is leaked via redirect responses. (CWE-201, OWASP ZAP rule 10044)" })]));
    assert.ok(!/How to fix|OWASP ZAP rule/.test(b.why + b.fix), `${b.why} | ${b.fix}`);
  });
});

describe("round 3, 7 and 8: more grouping, environment-dependent results", () => {
  it("joins the speed numbers into one bug and the email and DNS settings into another", () => {
    const groups = groupFindings([
      f({ rule: "perf:lcp", title: "Main content takes 4.5 s to appear (LCP)" }),
      f({ rule: "perf:ttfb", title: "Server takes 2.2 s to start answering" }),
      f({ rule: "lighthouse:perf-tbt", title: "Total Blocking Time is 1,070 ms (Lighthouse, phone)" }),
      f({ rule: "lighthouse:perf-mainthread-work-breakdown", title: "Minimize main-thread work (5.9 s)" }),
      f({ rule: "perf:no-cdn", title: "No CDN in front of the site" }),
      f({ rule: "dns:dmarc-none", title: "DMARC only watches (p=none)" }),
      f({ rule: "dns:mta-sts-testing", title: "MTA-STS is only in testing mode" }),
      f({ rule: "dns:no-dnssec", title: "The domain is not signed with DNSSEC" }),
      f({ rule: "dns:no-caa", title: "No CAA record" }),
    ]);
    assert.deepEqual(groups.map((g) => g.key).sort(), ["family:email-dns", "family:slow-load"]);
    const bugs = bugList(run(groups.flatMap((g) => g.items)));
    const dns = bugs.find((b) => b.key === "family:email-dns")!;
    assert.equal(dns.title, "Email and DNS hardening");
    assert.equal(dns.parts?.length, 4);
    const speed = bugs.find((b) => b.key === "family:slow-load")!;
    assert.equal(speed.parts?.length, 5);
    assert.match(speed.parts!.map((p) => p.name).join(" | "), /Total Blocking Time/);
  });
  it("shows a low frame rate as environment dependent, outside the score and the top five", () => {
    const fps = f({ rule: "game:low-fps", category: "performance", severity: "medium", title: "Low frame rate (~5 fps)" });
    const [b] = bugList(run([fps]));
    assert.equal(b.envDependent, true);
    assert.equal(scoreFindings([fps], 1, ["performance"]).overallScore, 100);
    assert.equal(topFixes(groupFindings([fps])).length, 0);
    assert.match(reportHtml(run([fps]), "Shop", "GLV"), /Environment dependent/);
  });
});

describe("round 3, 9: every count says what it counts", () => {
  it("labels checks in the report and testing types in the appendix", () => {
    const r = run([f({ rule: "x", title: "X" })]);
    assert.match(reportHtml(r, "Shop", "GLV"), /checks<\/b> were switched on for this test/);
    const app = appendixHtml(r, "Shop", "GLV");
    assert.match(app, /These numbers count <b>testing types<\/b>/);
    assert.match(app, /checks, the same \d+ as in the short report/);
  });
});

describe("round 3, 10: the known-bug benchmark scorecard", () => {
  it("counts found, missed and false alarms on trap pages", () => {
    const base = "http://127.0.0.1:1";
    const card = scoreBenchmark([
      f({ rule: "ui:text-cut-off", title: "1 label is cut off on a phone", pageUrl: `${base}/labels` }),
      f({ rule: "hack:defaced-check", title: "Defacement words", pageUrl: `${base}/blog/security-story`, severity: "high" }),
    ]);
    assert.equal(card.found.length, 1);
    assert.equal(card.missed.length, PLANTED.length - 1);
    assert.equal(card.falseAlarms.length, 1);
    assert.equal(card.traps, TRAPS.length);
    const prev = { ...card, at: "", ms: 0, found: [...card.found, card.missed[0]], missed: card.missed.slice(1), falseAlarms: [] };
    const ch = changes({ ...card, at: "", ms: 0 }, prev);
    assert.equal(ch.lost.length, 1);
    assert.equal(ch.newFalse.length, 1);
  });
});
