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
    assert.deepEqual(o.counts, { passed: 1, failed: 1, "could-not-test": 3, "not-applicable": 1 });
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

  it("leaves out bugs marked as a false alarm, and marks New and Came back", () => {
    const r = run(findings);
    const keys = [findings[0], findings[1], findings[3]].map((x) => issueKey(x));
    const issues = [
      issue({ id: "i1", key: "SHOP-1", fingerprint: keys[0], firstSeenRunId: "run-2" }),
      issue({ id: "i2", key: "SHOP-2", fingerprint: keys[1], status: "false_alarm" }),
      issue({ id: "i3", key: "SHOP-3", fingerprint: keys[2], status: "reopened", history: [{ at: "", type: "regression", text: "Came back", runId: "run-2" }] }),
      issue({ id: "i4", key: "SHOP-4", fingerprint: "gone", status: "verified", history: [{ at: "", type: "verified", text: "fixed", runId: "run-2" }] }),
    ];
    const bugs = bugList(r, issues);
    assert.equal(bugs.length, 2);
    assert.equal(bugs.find((b) => b.ref === "SHOP-1")?.change, "new");
    assert.equal(bugs.find((b) => b.ref === "SHOP-3")?.change, "came-back");
    const html = reportHtml(r, "Shop", "GLV", { issues });
    assert.ok(!html.includes("Image has no alt text"), "false alarm is not in the report");
    assert.ok(html.includes("Came back"));
    assert.ok(html.includes("Fixed since the last test"));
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
    assert.ok(html.includes("Medium and Low bugs"));
    assert.ok(html.includes("Quick win") || html.includes("under 30 min") || html.includes("a few hours"));
  });
});
