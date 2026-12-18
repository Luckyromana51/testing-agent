import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bugList, expectedFor, isRawTool, plainLines } from "../src/bugs.js";
import { groupFindings } from "../src/group.js";
import { compareHistory, snapOf, type SiteSnapshot } from "../src/history.js";
import { appendixHtml, reportHtml, scoreTrend } from "../src/report-html.js";
import { applyVerdict, verdictOf } from "../src/runner/recheck.js";
import { isDemoPath, sameSite } from "../src/runner/urls.js";
import { RECHECK_AT_ONCE, RECHECK_PAGES, speedSeverity } from "../src/agents/web/speed.js";
import { proofOf } from "../src/tester/proof.js";
import type { CaseResult, TesterReport } from "../src/tester/types.js";
import { profilesFor } from "../src/tools/p4-device.js";
import { classifyReason } from "../src/outcomes.js";
import type { Finding, Run } from "../src/types.js";

/* Lucky's fourth round (2 December 2026). */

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
  id: "run-4",
  projectId: "p1",
  url: "https://shop.test/",
  status: "done",
  createdAt: "2026-12-02T00:00:00Z",
  progress: [],
  result: { startUrl: "https://shop.test/", startedAt: "", finishedAt: "", pages: [{ url: "https://shop.test/", status: 200, title: "", loadMs: 1, screenshot: "page-0.jpg" }], findings, scores: { mobile: 80 }, overallScore: 80, ...extra },
});

describe("round 4, 1: a High is tested again before it is reported", () => {
  it("keeps what is there after closing pop-ups, drops what a pop-up caused, lowers what does not come back", () => {
    assert.equal(verdictOf(true, true, true), "keep");
    assert.equal(verdictOf(true, false, true), "drop");
    assert.equal(verdictOf(true, true, false), "keep");
    assert.equal(verdictOf(false, false, false), "manual");
  });
  it("marks a High that did not come back as 'needs a manual check' (round 6: out of the bugs and the score)", () => {
    const x = f({ severity: "high", title: "The I agree box is covered" });
    assert.equal(applyVerdict(x, "manual", 3), true);
    // Round 6: it keeps its severity as what it would be if a person confirms it, and goes to the
    // "Needs manual check" section instead of the bug list.
    assert.equal(x.severity, "high");
    assert.equal(x.manual?.kind, "not-confirmed");
    assert.equal(x.title, "The I agree box is covered");
    assert.equal(x.confidence, "low");
    const gone = f({ severity: "high" });
    assert.equal(applyVerdict(gone, "drop", 3), false);
  });
});

describe("round 4, 2: speed measured alone decides the severity", () => {
  it("measures 10 to 20 pages, 1 or 2 at a time", () => {
    assert.ok(RECHECK_PAGES >= 10 && RECHECK_PAGES <= 20);
    assert.ok(RECHECK_AT_ONCE >= 1 && RECHECK_AT_ONCE <= 2);
  });
  it("sets the severity from the median measured alone", () => {
    assert.equal(speedSeverity("perf:lcp", 4100), "high");
    assert.equal(speedSeverity("perf:lcp", 3000), "medium");
    assert.equal(speedSeverity("perf:lcp", 2000), "info");
    assert.equal(speedSeverity("perf:ttfb", 900), "low");
  });
  it("never puts a reading taken under load in the bug list or the top fixes", () => {
    const loaded = f({ rule: "perf:lcp", category: "performance", severity: "info", underLoad: true, title: "Main content takes 24.4 s to appear (LCP)" });
    const r = run([loaded], { scores: { performance: 100 } });
    assert.equal(bugList(r).length, 0);
    const html = reportHtml(r, "Shop", "GLV");
    assert.doesNotMatch(html, /Fix these 5 first/);
    assert.match(html, /for information only/);
    assert.match(appendixHtml(r, "Shop", "GLV"), /Speed measured during the main test \(information only\)/);
  });
});

const tcase = (over: Partial<CaseResult>): CaseResult => ({
  id: "c",
  kind: "contact-submit",
  title: "Contact form: fill it in and send it (test mode)",
  url: "https://co.test/contact",
  why: "",
  expected: "",
  actual: "Test mode: the form took the details",
  status: "passed",
  severity: "high",
  by: "rules",
  steps: [
    { n: 1, text: "Type a name", ok: true, ms: 1 },
    { n: 2, text: "Press Send", ok: true, ms: 1, screenshot: "step-2.jpg" },
  ],
  outputs: [],
  consoleErrors: [],
  failedRequests: [],
  tries: 1,
  failures: 0,
  confidence: "high",
  ms: 1,
  ...over,
});

const report = (cases: CaseResult[]): TesterReport => ({
  version: 1,
  startedAt: "",
  finishedAt: "",
  site: { startUrl: "https://co.test/", purpose: "A company site", pages: [], understoodBy: "rules" },
  brain: "GLV's rules (no AI model set)",
  cases,
  reviews: [],
  safeMode: true,
  notes: [],
});

describe("round 4, 3: 'Tested like a human' has proof", () => {
  it("says Not applicable for file conversion on a company site, and every Passed has its log", () => {
    const { types, tasks } = proofOf(report([tcase({}), tcase({ id: "m", kind: "main-menu", title: "Use the main menu: About, Contact", actual: "Every menu link opened its page" })]));
    const conversion = types.find((t) => t.type === "File conversion output checks")!;
    assert.equal(conversion.status, "not-applicable");
    for (const t of types.filter((x) => x.status === "passes")) {
      assert.match(t.proof, /\d+ tasks?, \d+ steps/);
      assert.ok(t.shots?.length, `${t.type} has pictures`);
    }
    assert.notEqual(new Set(types.map((t) => t.proof)).size, 1, "the rows do not all say the same thing");
    assert.equal(tasks.length, 2);
    assert.equal(tasks[0].steps, 2);
  });
  it("lists the AI tester's tasks in the main report", () => {
    const r = run([], { tools: [{ id: "ai-tester", name: "AI tester", status: "done", ms: 1, findings: 0, tasks: [{ title: "Contact form: fill it in and send it (test mode)", status: "passed", steps: 6, checked: "Test mode: the form took the details" }] }] });
    const html = reportHtml(r, "Co", "GLV");
    assert.match(html, /Tested like a human: the AI tester's tasks/);
    assert.match(html, /Contact form: fill it in and send it \(test mode\)/);
  });
});

describe("round 4, 4 and 5: short, plain bug cards", () => {
  it("shows one 'Should be' per bug and one line per part", () => {
    const groups = groupFindings([
      f({ rule: "dns:dmarc-none", title: "DMARC only watches (p=none)" }),
      f({ rule: "dns:mta-sts-testing", title: "MTA-STS is only in testing mode" }),
      f({ rule: "dns:no-dnssec", title: "The domain is not signed with DNSSEC" }),
    ]);
    const r = run(groups.flatMap((g) => g.items), { scores: { security: 80 } });
    const html = reportHtml(r, "Shop", "GLV") + appendixHtml(r, "Shop", "GLV");
    assert.doesNotMatch(html, /<th>Should be<\/th>/);
    assert.match(html, /class="partlist"/);
  });
  it("keeps raw tool text out of cards, and puts it in the appendix", () => {
    for (const raw of ["cipherlist_OBSOLETED: offered", "FS_TLS12_sig_algs: ECDSA+SHA256", "DNS_CAArecord: --", "'sha256-Du+OJKJSbdUgz5nrHe"]) assert.ok(isRawTool(raw), raw);
    assert.ok(!isRawTool("The I agree box is covered by the bottom menu"));
    assert.deepEqual(plainLines("cipherlist_OBSOLETED: offered\nThe server offers CBC ciphers"), ["The server offers CBC ciphers"]);
    const tls = f({ rule: "testssl:cipherlist_OBSOLETED", category: "security", severity: "medium", title: "The server offers obsolete CBC ciphers", evidence: "cipherlist_OBSOLETED: offered" });
    const r = run([tls], { scores: { security: 90 } });
    const [b] = bugList(r);
    assert.doesNotMatch(`${b.actual} ${b.found ?? ""} ${b.steps.join(" ")}`, /cipherlist_OBSOLETED/);
    assert.match(appendixHtml(r, "Shop", "GLV"), /Raw tool output by bug[\s\S]*cipherlist_OBSOLETED: offered/);
  });
  it("writes a real Expected, never 'This does not happen'", () => {
    const titles = [
      ["dpdp:notice-no-withdraw", "Privacy notice does not explain how to withdraw consent"],
      ["x:tap", "40 tap target(s) too small or too close together on phones"],
      ["x:alt", "Images have no alt text"],
      ["x:hsts", "Missing HSTS header"],
      ["x:spell", "Spelling mistakes on the page"],
    ];
    for (const [rule, title] of titles) {
      const e = expectedFor(rule, rule, title) ?? "";
      assert.ok(e && !/This does not happen/.test(e), `${title} -> ${e}`);
    }
    const bugs = bugList(run(titles.map(([rule, title]) => f({ rule, title }))));
    for (const b of bugs) assert.doesNotMatch(b.expected, /This does not happen/);
  });
  it("joins the missing items of one privacy notice into one bug, with steps that open the notice", () => {
    const notice = "https://co.test/privacy";
    const items = ["the purpose of each use of data", "how to withdraw consent", "how to complain to the Data Protection Board"].map((w, i) =>
      f({ rule: `dpdp:notice-no-${i}`, category: "security", severity: "medium", title: `Privacy notice does not explain ${w}`, pageUrl: notice, steps: [`Open the privacy notice: ${notice}`], expected: `The privacy notice explains ${w}.` }),
    );
    const bugs = bugList(run([...items, f({ rule: "dpdp:english-only", category: "security", severity: "low", title: "Privacy notice only in English", pageUrl: notice })], { scores: { security: 80 } }));
    // Round 10 (Lucky, item 9): the "missing items" card holds only items really missing; "only in
    // English" is its own card, not a missing item.
    assert.equal(bugs.length, 2);
    assert.equal(bugs[0].key, "family:privacy-notice");
    assert.equal(bugs[0].parts?.length, 3);
    assert.ok(bugs.some((b) => b.key.startsWith("dpdp:english-only")));
    assert.match(bugs[0].steps[0], /privacy notice: https:\/\/co\.test\/privacy/);
    assert.doesNotMatch(bugs[0].steps.join(" "), /home page|named in the title/);
  });
});

describe("round 4, 6: pictures", () => {
  it("shows no plain page picture for a server setting the page cannot show", () => {
    const [b] = bugList(run([f({ rule: "sec:hsts-missing", category: "security", title: "Missing HSTS header" })], { scores: { security: 90 } }));
    assert.equal(b.screenshot, undefined);
    const [ui] = bugList(run([f({ rule: "mobile-overflow", title: "The page scrolls sideways" })]));
    assert.equal(ui.screenshot, "page-0.jpg");
  });
});

describe("round 4, 8: device profiles, one ID, bug age and the score trend", () => {
  it("tests watch, TV, car and IoT screens only when the project needs them", () => {
    assert.equal(profilesFor("website").length, 0);
    assert.deepEqual(profilesFor("ecommerce").map((p) => p.key), ["kiosk"]);
    assert.equal(profilesFor("website", "all").length, 5);
    assert.equal(classifyReason("Not applicable: a company website is not made for watches, TVs, cars, kiosks or IoT panels."), "not-applicable");
  });
  it("counts how many runs a bug has been open, and shows one ID per bug", () => {
    const a = f({ rule: "a", title: "A thing is broken", severity: "high" });
    const snap = (id: string, score: number): SiteSnapshot => ({ runId: id, at: "2026-12-01", host: "shop.test", product: "website", bugs: groupFindings([a]).map(snapOf), score });
    const cmp = compareHistory(groupFindings([a]).map(snapOf), [snap("r2", 70), snap("r1", 66)]);
    assert.equal([...cmp!.age.values()][0], 3);
    const r = run([a]);
    const html = reportHtml(r, "Shop", "GLV", { earlier: [snap("r2", 70), snap("r1", 66)], issues: [{ id: "i1", key: "SHOP-7", projectId: "p1", fingerprint: groupFindings([a])[0].key, title: "A", status: "open", severity: "high", firstSeen: "", lastSeen: "", runs: 1 } as never] });
    assert.match(html, /Open for 3 runs/);
    assert.doesNotMatch(html, /· SHOP-7/);
    assert.match(html, /Score trend<\/b> over the last 3 tests with the same scope: 66 → 70 → \d+/);
  });
  it("draws no trend line for the first test of a site", () => {
    assert.equal(scoreTrend([], 80), "");
  });
});

describe("round 4, 9: the crawler stays on the site", () => {
  it("treats another domain as another site, and a subdomain as the same site", () => {
    assert.equal(sameSite("https://auth.openai.com/login", "imgtopdftools.com"), false);
    assert.equal(sameSite("https://www.imgtopdftools.com/convert", "imgtopdftools.com"), true);
    assert.ok(isDemoPath("https://imgtopdftools.com/examples/sample.pdf", "https://imgtopdftools.com/"));
  });
});
