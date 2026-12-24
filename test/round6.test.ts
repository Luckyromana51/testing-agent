import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { chromium, type Browser } from "playwright";
import { scoreBenchmark, TESTER_PAGES, TRAPS } from "../src/benchmark/index.js";
import { spamFilter, startKnownBugSite } from "../src/benchmark/site.js";
import { compareRuns, falseAlarms } from "../src/bugs.js";
import { ticking } from "../src/agents/web/dark-patterns.js";
import { openCarefully, openVerdict } from "../src/agents/web/open-check.js";
import { clsOf, differsALot, recheckPlan, speedSeverity } from "../src/agents/web/speed.js";
import { layoutBreaks } from "../src/agents/web/visual-layout.js";
import { compareHistory, FalseAlarmSet, type SiteSnapshot } from "../src/history.js";
import { couldNotAct, gateSevere, manualOf, splitManual, toManual } from "../src/manual-checks.js";
import { falseAlarmList, manualSection, reportHtml } from "../src/report-html.js";
import { applyVerdict } from "../src/runner/recheck.js";
import { judge } from "../src/tester/flows.js";
import { runAiTester, secondMethod } from "../src/tester/index.js";
import { rulesBrain } from "../src/tester/llm.js";
import type { RunData } from "../src/tester/runner.js";
import type { TestCase } from "../src/tester/types.js";
import type { Finding, Issue, Run } from "../src/types.js";

/* Lucky, December 2026, round 6: seven false alarms, the general rules, and seven known-good cases. */

const f = (over: Partial<Finding>): Finding => ({ category: "functional", rule: "x", severity: "high", title: "T", detail: "", pageUrl: "https://site.test/", ...over }) as Finding;
const data = (over: Partial<RunData>): RunData => ({ steps: [], outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], stopped: [], tracking: [], messages: [], downloads: 0, finalUrl: "", finalText: "", ms: 0, ...over });
const tc = (kind: TestCase["kind"], over: Partial<TestCase> = {}): TestCase => ({ id: "c1", kind, title: kind, why: "", url: "https://site.test/", steps: [], expected: "", severity: "high", by: "rules", ...over });

describe("round 6, 1: the privacy notice is broken only when the server answers an error twice, by two methods", () => {
  it("a page that answers in the browser is fine, whatever the direct request did", () => {
    const v = openVerdict([
      { how: "request (direct)", got: { error: "Timeout 15000ms exceeded" } },
      { how: "browser (real page, longer wait)", got: { status: 200, text: "Privacy notice" } },
    ]);
    assert.equal(v.state, "ok");
  });
  it("no answer at all is 'could not check', never a bug", () => {
    const v = openVerdict([
      { how: "request (direct)", got: { error: "Timeout" } },
      { how: "browser (real page, longer wait)", got: { error: "net::ERR_CONNECTION_RESET" } },
      { how: "request (again, longer wait)", got: { error: "Timeout" } },
    ]);
    assert.equal(v.state, "no-answer");
  });
  it("one error is not enough; two errors by the same method are not either", () => {
    assert.equal(openVerdict([{ how: "request (direct)", got: { status: 500, text: "" } }, { how: "browser (real page, longer wait)", got: { error: "Timeout" } }]).state, "no-answer");
    assert.equal(openVerdict([{ how: "request (direct)", got: { status: 404, text: "" } }, { how: "request (again, longer wait)", got: { status: 404, text: "" } }]).state, "no-answer");
    const v = openVerdict([{ how: "request (direct)", got: { status: 404, text: "" } }, { how: "browser (real page, longer wait)", got: { status: 404, text: "" } }]);
    assert.equal(v.state, "error");
  });
});

describe("round 6, general rules: Could not test, Needs manual check, a second method for High and Critical", () => {
  it("knows when the tool could not act", () => {
    for (const t of ["Could not find the name field", "Timeout 30000ms exceeded", "No answer", "element is not visible", "net::ERR_TIMED_OUT", "waiting for locator('#x')"]) assert.ok(couldNotAct(t), t);
    for (const t of ["The countdown starts again on every visit", "Page returned HTTP 500", "Broken link on your site"]) assert.ok(!couldNotAct(t), t);
  });
  it("a High the tool could not do becomes Could not test; an unconfirmed observation becomes Not confirmed; a fact stays", () => {
    const list = [
      f({ rule: "a", title: "Contact form: failed", actual: "Could not find the name field", agent: "tool.ai-tester" }),
      f({ rule: "b", title: "Menu: failed", actual: "The menu did not change", agent: "tool.ai-tester" }),
      f({ rule: "c", title: "Confirmed", agent: "tool.ai-tester", confirmedBy: "Failed again in a fresh browser, and the network log shows the server error (500)" }),
      f({ rule: "d", title: "No HSTS header", agent: "web.security-headers" }),
      f({ rule: "e", title: "Low one", severity: "low", agent: "tool.ai-tester" }),
    ];
    gateSevere(list, (x) => x.agent === "tool.ai-tester");
    assert.equal(list[0].manual?.kind, "could-not-test");
    assert.equal(list[1].manual?.kind, "not-confirmed");
    assert.equal(list[2].manual, undefined);
    assert.equal(list[3].manual, undefined, "read from the server's answer: a fact");
    assert.equal(list[4].manual, undefined, "only High and Critical need the second method");
    const manual = splitManual(list);
    assert.equal(manual.length, 2);
    assert.equal(list.length, 3, "the manual ones leave the bug list");
    for (const m of manual) assert.ok(m.steps.length >= 2 && m.steps.length <= 3, "2 or 3 steps");
  });
  it("a re-test that does not see it again keeps its severity, but goes to Needs manual check", () => {
    const x = f({ rule: "ui:overlap", severity: "high", title: "Text overlaps" });
    applyVerdict(x, "manual", 2);
    assert.equal(x.severity, "high");
    assert.equal(x.manual?.kind, "not-confirmed");
    const y = f({ rule: "ui:overlap" });
    applyVerdict(y, "keep", 2);
    assert.ok(y.confirmedBy);
  });
  it("a tester failure has a second method only with direct evidence, failing again", () => {
    assert.equal(secondMethod(data({ steps: [{ n: 1, text: "Check", ok: false, ms: 1, error: "x answered with an error (HTTP 500)" }] }), 1), undefined, "once is not confirmed");
    assert.match(secondMethod(data({ steps: [{ n: 1, text: "Check", ok: false, ms: 1, error: "x answered with an error (HTTP 500)" }] }), 3) ?? "", /HTTP 500/);
    assert.equal(secondMethod(data({ steps: [{ n: 1, text: "Look", ok: false, ms: 1, error: "the text was not there" }] }), 3), undefined, "read only from the screen");
  });
});

describe("round 6, 2 to 5: the tester's judge", () => {
  it("the phone menu: an item not seen is 'Needs manual check', never a failure", () => {
    const v = judge(tc("main-menu"), data({ steps: [{ n: 1, text: "Look for Work", ok: false, ms: 1, error: 'Needs manual check: the menu opened, but "Work" was not seen in it' }] }));
    assert.equal(v.status, "blocked");
  });
  it("the contact form: a field not found is 'Could not test'", () => {
    const v = judge(tc("contact-submit"), data({ steps: [{ n: 1, text: "Fill the name field", ok: false, ms: 1, error: "Could not find the name field (looked by label, placeholder, role and name)" }] }));
    assert.equal(v.status, "blocked");
    assert.match(v.actual, /^Could not test/);
  });
  it("booking: a panel with date and time on the same page is a pass", () => {
    const v = judge(tc("book-meeting"), data({ finalUrl: "https://site.test/", finalText: "Talk to our team", controls: { dateTime: 2, calendar: false, bookingFrame: "" } }));
    assert.equal(v.status, "passed");
    assert.equal(judge(tc("book-meeting"), data({ finalUrl: "https://site.test/", finalText: "Talk to our team", controls: { dateTime: 0, calendar: false, bookingFrame: "" } })).status, "failed");
  });
  it("spam filter: blocked fake text passes; a blocked realistic enquiry is 'Could not test (blocked by spam filter)'", () => {
    assert.equal(judge(tc("contact-spam", { severity: "low" }), data({ messages: ["Your message was flagged as spam and was not sent."] })).status, "passed");
    const v = judge(tc("contact-submit"), data({ messages: ["Your message was flagged as spam: please use your real email address."] }));
    assert.equal(v.status, "blocked");
    assert.match(v.actual, /blocked by spam filter/);
  });
  it("the test site's spam filter blocks throw-away text and made-up addresses, and takes a real enquiry", () => {
    const body = (o: Record<string, string>) => new URLSearchParams(o);
    const real = { fullname: "Rahul Mehta", email: "rahul@glv.test", message: "Hello, I would like to know more about your services and pricing." };
    assert.equal(spamFilter(body(real), true), null);
    assert.match(spamFilter(body({ ...real, message: "this is only for the testing purpose" }), false) ?? "", /spam/);
    assert.match(spamFilter(body({ ...real, email: "glv-test@example.com" }), true) ?? "", /spam/);
    assert.equal(spamFilter(body({ ...real, email: "glv-test@example.com" }), false), null);
  });
});

describe("round 6, 6: layout jumps and speed on a clean first load", () => {
  it("CLS is the largest burst of shifts during the first load, not every shift of the visit", () => {
    // Small shifts while loading (0.05), then the test's own scrolling 10 s later (0.6).
    assert.equal(clsOf([[300, 0.03], [500, 0.02], [12_000, 0.6]], 2000).toFixed(2), "0.05");
    // Bursts more than 1 s apart are not added up.
    assert.equal(clsOf([[100, 0.05], [1500, 0.05], [3000, 0.05]], 4000).toFixed(2), "0.05");
    assert.equal(clsOf([[100, 0.05], [600, 0.05]], 4000).toFixed(2), "0.10");
  });
  it("CLS severity follows Google's thresholds", () => {
    assert.equal(speedSeverity("perf:cls", 0.8), "medium");
    assert.equal(speedSeverity("perf:cls", 0.15), "low");
    assert.equal(speedSeverity("perf:cls", 0.05), "info");
  });
  it("re-measures layout jumps alone too, by how far over the limit they are", () => {
    const plan = recheckPlan([
      { rule: "perf:cls", title: "Layout jumps while loading (CLS 0.80)", pageUrl: "https://x.test/a" },
      { rule: "perf:lcp", title: "Main content takes 3.0 s to appear (LCP)", pageUrl: "https://x.test/b" },
    ]);
    assert.deepEqual(plan.sort(), ["https://x.test/a", "https://x.test/b"]);
  });
  it("PageSpeed numbers that differ a lot mean 'needs confirmation'", () => {
    assert.equal(differsALot(0.8, 0.02, 0.1), true, "PageSpeed says fine");
    assert.equal(differsALot(9000, 3000, 2500), true, "more than twice PageSpeed's number");
    assert.equal(differsALot(4200, 3900, 2500), false, "both slow, close");
    assert.equal(differsALot(3000, 7000, 2500), false, "PageSpeed is slower: it backs the problem up");
  });
});

describe("round 6, 7: carousels are not blocks off the side of the screen", () => {
  it("leaves out slides inside sliders and clipped boxes, and reports only when the page scrolls sideways", () => {
    const slides = Array.from({ length: 4 }, (_, i) => ({ tag: "div", left: 390 * (i + 1), right: 390 * (i + 2), width: 390, contained: true }));
    assert.equal(layoutBreaks(390, 390, slides).offCanvas.length, 0);
    assert.equal(layoutBreaks(390, 1200, [], false).sideScroll, 0, "the page cannot really scroll sideways");
    assert.ok(layoutBreaks(390, 1200, [], true).sideScroll > 0);
  });
});

describe("round 6: a countdown is a timer that is counting down", () => {
  it("a time that stands still (a meeting slot) is not a countdown", () => {
    assert.deepEqual(ticking(["10:00", "11:30"], ["10:00", "11:30"]), []);
    assert.deepEqual(ticking(["09:58"], ["09:57"]), [597]);
  });
});

describe("round 6: Needs manual check in the report, and false alarms remembered by rule, page and reason", () => {
  const manualFinding = toManual(f({ rule: "ai-tester:main-menu", title: "Use the main menu: failed", pageUrl: "https://site.test/" }), "not-confirmed", "Seen once, not confirmed.", ["Open https://site.test/ on a phone", "Press the menu button", "Check that: Work is in the menu."]);
  const run: Run = {
    id: "run-6",
    projectId: "p1",
    url: "https://site.test/",
    status: "done",
    createdAt: "2026-12-03T00:00:00Z",
    progress: [],
    result: {
      startUrl: "https://site.test/",
      startedAt: "",
      finishedAt: "",
      pages: [{ url: "https://site.test/", status: 200, title: "", loadMs: 1 }],
      findings: [f({ rule: "broken-link", title: "Broken link on your site", pageUrl: "https://site.test/" })],
      scores: { functional: 90 },
      overallScore: 90,
      manual: [manualOf(manualFinding)],
    },
  };
  const issue = (over: Partial<Issue>): Issue =>
    ({ id: "i1", key: "GLV-1", projectId: "p1", fingerprint: "k", rule: "broken-link", title: "Broken link on your site", detail: "", category: "functional", severity: "high", status: "false_alarm", occurrences: [{ pageUrl: "https://site.test/" }], firstSeenRunId: "r0", lastSeenRunId: "r0", firstSeenAt: "", lastSeenAt: "", updatedAt: "", history: [], ...over }) as Issue;

  it("shows a Needs manual check section with its steps, apart from the bugs", () => {
    const html = manualSection(run.result!);
    assert.match(html, /Needs manual check \(1\)/);
    assert.match(html, /Press the menu button/);
    assert.match(html, /not bugs/);
    assert.match(reportHtml(run, "Site", "GLV"), /1 needs a manual check/);
  });

  it("hides a false alarm by its rule and page template even when the wording changed, and shows its reason", () => {
    const marked = [issue({ fingerprint: "old wording", falseAlarm: { rules: ["broken-link@/"], pages: ["https://site.test/"], reason: "The link works in a browser", at: "", by: "Lucky" } })];
    const hidden = falseAlarms(marked);
    assert.ok(hidden instanceof FalseAlarmSet);
    assert.ok(hidden.hides({ key: "new wording", rules: ["broken-link@/"] }));
    assert.ok(!hidden.hides({ key: "new wording", rules: ["broken-link@/contact"] }), "another page is not hidden");
    const list = falseAlarmList(run.result!, marked);
    assert.deepEqual(list, [{ title: "Broken link on your site", reason: "The link works in a browser", by: "Lucky" }]);
    const html = reportHtml(run, "Site", "GLV", { issues: marked });
    // Round 7 (Lucky): false alarms are shown as "Removed".
    assert.match(html, /Removed \(1\): marked as a false alarm/);
    assert.match(html, /The link works in a browser/);
  });

  it("an earlier bug marked as a false alarm is 'False alarm', and one this test could not confirm is not 'Fixed'", () => {
    const earlier: SiteSnapshot[] = [
      {
        runId: "r0",
        at: "",
        host: "site.test",
        product: "website",
        bugs: [
          { id: "B-1", key: "fa", title: "Old false alarm", severity: "high", rules: ["web.x@/"] },
          { id: "B-2", key: "menu", title: "Use the main menu: failed", severity: "high", rules: ["ai-tester:main-menu|use the main menu: failed@/"] },
          { id: "B-3", key: "gone", title: "Really fixed", severity: "low", rules: ["seo:title@/"] },
        ],
      },
    ];
    const cmp = compareHistory([], earlier, new FalseAlarmSet([{ key: "fa" }]), new Set(["ai-tester:main-menu@/"]))!;
    assert.deepEqual(cmp.falseAlarm.map((b) => b.id), ["B-1"]);
    assert.deepEqual(cmp.unsure.map((b) => b.id), ["B-2"]);
    // Round 7 (Lucky): one clean test is "Not found this time"; "Fixed" needs a second one.
    assert.deepEqual(cmp.fixed.map((b) => b.id), []);
    assert.deepEqual(cmp.notFound.map((b) => b.id), ["B-3"]);
    const twice = compareHistory([], [{ ...earlier[0], runId: "r1", bugs: [] }, ...earlier], new FalseAlarmSet([{ key: "fa" }]), new Set(["ai-tester:main-menu@/"]))!;
    assert.deepEqual(twice.fixed.map((b) => b.id), ["B-3"]);
    assert.equal(twice.counts.fixed, 1);
    // compareRuns reads "Needs manual check" from the result itself.
    const viaRun = compareRuns({ result: { ...run.result!, findings: [] } }, earlier)!;
    assert.ok(!viaRun.fixed.some((b) => b.id === "B-2"));
  });
});

describe("round 6: the known-good cases of the benchmark", () => {
  it("any High or Critical on a known-good page is a false alarm", () => {
    const card = scoreBenchmark([f({ rule: "anything:new", severity: "high", title: "Something", pageUrl: "http://127.0.0.1/book" })]);
    assert.equal(card.falseAlarms.length, 1);
    assert.ok(TRAPS.filter((t) => t.severe).length >= 7);
  });

  let site: Awaited<ReturnType<typeof startKnownBugSite>>;
  let browser: Browser;
  before(async () => {
    site = await startKnownBugSite();
    browser = await chromium.launch();
    process.env.ALLOW_PRIVATE_TARGETS = "1";
  });
  after(async () => {
    await browser?.close();
    await site?.close();
  });

  it("opens the slow-for-bots privacy notice in a real browser after the direct request gets no answer", { timeout: 60_000 }, async () => {
    const context = await browser.newContext();
    try {
      const v = await openCarefully(context, new URL("/privacy-notice", site.url).href, { firstTimeout: 1500, pause: 100 });
      assert.equal(v.state, "ok");
      if (v.state === "ok") {
        assert.match(v.how, /^browser/);
        assert.match(v.text, /grievance\s+officer/i);
      }
    } finally {
      await context.close();
    }
  });

  it("the AI tester passes the phone menu, the booking panel, the late form and the spam filter", { timeout: 900_000 }, async () => {
    const statuses: Record<string, string> = {};
    // Only the groups with the pages checked below (the tool pages are the benchmark's, and take long).
    const groups = TESTER_PAGES.filter((g) => g.some((p) => ["/phone-menu", "/book", "/late-form", "/spam-form"].includes(p)));
    for (const [i, group] of groups.entries()) {
      const urls = group.map((p) => new URL(p, site.url).href);
      const { report } = await runAiTester({ startUrl: urls[0], urls, brain: rulesBrain, artifactsDir: `/tmp/glv-r6-${process.pid}-${i}`, workDir: `/tmp/glv-r6-${process.pid}-${i}-w`, log: () => {}, maxPages: urls.length, sendForms: true, aiPlan: false, review: false, browser });
      for (const c of report.cases) statuses[`${new URL(c.url).pathname} ${c.kind}`] = `${c.status}: ${c.actual}`;
    }
    const st = (k: string) => statuses[k]?.split(":")[0];
    assert.equal(st("/phone-menu main-menu"), "passed", statuses["/phone-menu main-menu"]);
    assert.equal(st("/book book-meeting"), "passed", statuses["/book book-meeting"]);
    assert.equal(st("/late-form contact-validation"), "passed", statuses["/late-form contact-validation"]);
    assert.equal(st("/late-form contact-submit"), "passed", statuses["/late-form contact-submit"]);
    assert.equal(st("/late-form contact-spam"), "passed", statuses["/late-form contact-spam"]);
    assert.equal(st("/spam-form contact-spam"), "passed", statuses["/spam-form contact-spam"]);
    assert.equal(st("/spam-form contact-submit"), "blocked", statuses["/spam-form contact-submit"]);
    assert.match(statuses["/spam-form contact-submit"], /blocked by spam filter/);
  });
});
