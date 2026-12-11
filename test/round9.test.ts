import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import vm from "node:vm";
import { after, before, describe, it } from "node:test";
import { chromium, type Browser } from "playwright";
import { cleanConsoleAgent, messageKey, reconcileConsole } from "../src/agents/web/console-clean.js";
import { codeLikeValue } from "../src/agents/web/page.js";
import { extractNap, phoneKey } from "../src/agents/web/seo-more.js";
import { cspParts } from "../src/agents/web/signals.js";
import { judgeCrm, mergeRuns, menuCheck, scoreBenchmark, type RunSeen, type Scorecard } from "../src/benchmark/index.js";
import { humanPatternFix, TASK_FIXES } from "../src/fixes-human.js";
import { compareWithHuman } from "../src/human-compare.js";
import { releaseSummary } from "../src/release.js";
import { cleanPlan, draftPlan, planGoals, planLines } from "../src/test-plan.js";
import { dashboardVerdict, entityOf, importCsv, listTotal, numberNear } from "../src/tester/crm-suite.js";
import { decide, decideByRules, quotedWords, SCREEN_JS, screenJudge, type Screen } from "../src/tester/decide.js";
import { FILL_JS, requirementPreview } from "../src/tester/features.js";
import { bookingOpened, judge, menuEntries, NETWORK_NOISE, retryFormVerdict, sessionVerdict } from "../src/tester/flows.js";
import { isRealPairwise } from "../src/tester/proof.js";
import { badValues, TEST_DATA, type DataField } from "../src/tester/test-data.js";
import { MESSAGES_JS } from "../src/tester/tool-steps.js";
import type { CaseResult, TestCase } from "../src/tester/types.js";
import { activeMail, brandOf, lookalikeRisk, parkedBy } from "../src/tools/lookalike.js";
import type { Finding } from "../src/types.js";

/*
 * Round 9 (Lucky, December 2026): the false alarms and wrong results from a real site, and the
 * senior-QA features (test plan, requirements, decide(), test data, state tests, CRM suite,
 * release summary, the known-bug site's flaky runs and human comparison).
 */

const f = (x: Partial<Finding>): Finding => ({ category: "functional", rule: "x", severity: "medium", title: "T", detail: "", pageUrl: "http://site.test/", ...x }) as Finding;

describe("round 9, A: false alarms", () => {
  it('"undefined" or "NaN" inside a sentence is not a broken value; a whole price that says ₹NaN is', () => {
    assert.equal(codeLikeValue("Automating an undefined lifecycle stage", "Automating an undefined lifecycle stage"), false);
    assert.equal(codeLikeValue("Reports never show NaN or empty numbers", "Reports never show NaN or empty numbers: a stage with no leads counts as zero."), false);
    assert.equal(codeLikeValue("undefined", "undefined"), true);
    assert.equal(codeLikeValue("₹NaN", "₹NaN"), true);
    assert.equal(codeLikeValue("$NaN", "$NaN"), true);
    assert.equal(codeLikeValue("undefined undefined", "Welcome back, undefined undefined"), true);
    assert.equal(codeLikeValue("[object Object]", "Name: [object Object]"), true);
    assert.equal(codeLikeValue("Total: NaN", "Total: NaN"), true);
  });

  it("reads phone numbers only from visible text, tel: links and structured data, never from a CSS file's version", () => {
    const home = '<html><head><link rel="stylesheet" href="/assets/style.css?v=13d1e19071333190"><script>var v="19071333190"</script></head><body><p>Office: Sector 62, Noida 201301</p></body></html>';
    assert.deepEqual(extractNap(home).phones, []);
    const contact = '<body><a href="tel:+919041442356">+91 90414 42356</a><img src="/x.png?v=19071333190" data-id="19071333190"></body>';
    const phones = extractNap(contact).phones;
    assert.ok(phones.length >= 1);
    assert.ok(phones.every((p) => phoneKey(p) === "9041442356"), phones.join(", "));
    assert.equal(phoneKey("+91 90414 42356"), phoneKey("090414 42356"));
    assert.deepEqual(extractNap('<script type="application/ld+json">{"telephone": "+91-90414-42356"}</script>').phones.map(phoneKey), ["9041442356"]);
  });

  it("lookalike domains: a parked page is Medium; High needs a sign-in form seen twice, a copy, or working mail", () => {
    assert.equal(parkedBy('<html><script src="https://img1.wsimg.com/parking-lander/static/js/main.js"></script>This domain is for sale</html>'), "GoDaddy");
    assert.equal(parkedBy("<html><body>Welcome to our bakery</body></html>"), undefined);
    assert.equal(parkedBy("<html></html>", ["ns1.sedoparking.com"]), "Sedo");
    const l = { name: "lvinfotechsolutions.com", addresses: ["1.2.3.4"], mx: [] };
    assert.equal(lookalikeRisk(l, ["9.9.9.9"], { opened: true, parked: "GoDaddy" }, false)?.severity, "medium");
    assert.equal(lookalikeRisk(l, ["9.9.9.9"], { opened: true, loginForm: true, loginTwice: true }, false)?.severity, "high");
    assert.equal(lookalikeRisk(l, ["9.9.9.9"], { opened: true, loginForm: true }, false)?.severity, "medium");
    assert.equal(lookalikeRisk(l, ["1.2.3.4"], { opened: true }, false), null, "the client's own server");
    assert.equal(activeMail({ ...l, mx: ["mx.parkingcrew.net"] }, [], true), false);
    assert.equal(activeMail({ ...l, mx: ["mailstore1.secureserver.net"] }, [], true), false, "a registrar's default mail on a parked domain, with no sending record");
    // Round 10 (Lucky, item 4): GoDaddy's default mail records on a parked domain do not prove that mail works.
    assert.equal(activeMail({ ...l, mx: ["mailstore1.secureserver.net"] }, ["v=spf1 include:secureserver.net -all"], true), false);
    assert.equal(activeMail({ ...l, mx: ["mail.lvinfotechsolutions.com"] }, ["v=spf1 ip4:203.0.113.7 -all"], false), true, "its own mail server and its own sending record");
    assert.equal(brandOf("GLV Infotech Solutions | Software Company"), "GLV Infotech Solutions");
    assert.equal(brandOf("Home"), "");
  });

  it("cspParts reads Chrome's newer \"Connecting to ... violates\" message: the blocked address and the directive", () => {
    const p = cspParts(
      { text: "Connecting to 'https://snofje0za8n8.cloud.run/events?cee=no' violates the following Content Security Policy directive: \"connect-src 'self' https://www.google-analytics.com\". The action has been blocked.", source: "https://site.test/assets/app.js", line: 12, column: 5 },
      "https://site.test/",
    );
    assert.equal(p.blocked, "https://snofje0za8n8.cloud.run/events?cee=no");
    assert.equal(p.directive, "connect-src 'self' https://www.google-analytics.com");
    assert.match(p.what, /a connection to https:\/\/snofje0za8n8\.cloud\.run/);
    assert.match(p.where, /app\.js, line 12, column 5/);
  });
});

describe("round 9, B: console errors on a clean load", () => {
  it("a console error the clean load also saw is confirmed; one it did not see goes to Needs manual check", () => {
    const url = "http://site.test/";
    const seen = f({ rule: "console-error", pageUrl: url, evidence: "Uncaught TypeError: x is not a function (from http://site.test/app.js)" });
    const own = f({ rule: "console-error", pageUrl: url, evidence: "Uncaught ReferenceError: glvHelper is not defined" });
    const moved: string[] = [];
    const r = reconcileConsole([seen, own], { url, before: ["Uncaught TypeError: x is not a function"], after: [] }, (x, why) => moved.push(`${x.evidence} | ${why}`));
    assert.equal(r.moved, 1);
    assert.match(moved[0], /glvHelper/);
    assert.ok(seen.confirmedBy);
    assert.equal(messageKey("Error at line 12, id 99"), messageKey("Error at line 7, id 3"));
  });

  describe("after the cookie banner is accepted", () => {
    let server: Server;
    let browser: Browser;
    let url = "";
    before(async () => {
      server = createServer((req, res) => {
        res.writeHead(200, { "content-type": "text/html", "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'" });
        res.end(
          `<!doctype html><title>Shop</title><h1>Shop</h1><div id="cookie"><p>We use cookies.</p><button type="button" id="ok">Accept all</button></div><script>document.getElementById("ok").addEventListener("click", function () { document.getElementById("cookie").remove(); fetch("https://snofje0za8n8.cloud.run.invalid/events?cee=no", { method: "POST", body: "{}" }).catch(function () {}); });</script>`,
        );
      });
      await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      browser = await chromium.launch();
    });
    after(async () => {
      await browser?.close();
      await new Promise((ok) => server.close(ok));
    });

    it("reports the CSP block with the exact message, the blocked address and the directive", { timeout: 90_000 }, async () => {
      const context = await browser.newContext();
      try {
        const site = {} as { cleanConsole?: { after: string[]; accepted: string } };
        const out = await cleanConsoleAgent.run({ browser: context, startUrl: url, origin: url.slice(0, -1), pages: [], site, log: () => {} } as never);
        const csp = out.find((x) => x.rule === "csp-violation");
        assert.ok(csp, `no CSP finding: ${out.map((x) => x.rule).join(", ")}; clean load ${JSON.stringify(site.cleanConsole)}`);
        assert.match(csp.title, /after accepting cookies/);
        assert.match(csp.evidence ?? "", /snofje0za8n8\.cloud\.run\.invalid/);
        assert.match(csp.evidence ?? "", /connect-src/);
        assert.equal(site.cleanConsole?.accepted, "Accept all");
      } finally {
        await context.close();
      }
    });
  });
});

describe("round 9, C: wrong results", () => {
  it('"Failed to fetch" is network noise, the form\'s own words are not', () => {
    assert.ok(NETWORK_NOISE.test("TypeError: Failed to fetch"));
    assert.ok(!NETWORK_NOISE.test("Enter your full name (at least 2 characters)"));
    assert.ok(!NETWORK_NOISE.test("Please check the highlighted fields and try again."));
  });

  it("a booking wizard, or a booking form with name, email and phone, counts as booking opened (no calendar needed)", () => {
    const base = { dateTime: 0, calendar: false, bookingFrame: "" };
    assert.match(bookingOpened({ ...base, contact: ["name", "email", "phone"], wizard: "1 Contact → 2 Schedule", meetingTypes: ["Google Meet", "Zoom", "Calendly"], timeButton: "Choose a time", dialog: true }) ?? "", /step-by-step booking form opened \(1 Contact → 2 Schedule\) with Google Meet, Zoom, Calendly/);
    assert.match(bookingOpened({ ...base, contact: ["name", "email", "phone"], dialog: true }) ?? "", /booking form opened in a panel/);
    assert.equal(bookingOpened({ ...base, contact: [] }), undefined);
  });

  it("reads the menu from the page, dropdowns included", () => {
    const m = menuEntries("Services|#|dropdown|Web apps\nDemo Panel|https://x.test/demo-panel|link\n|bad|link");
    assert.deepEqual(
      m.map((x) => [x.text, x.kind, x.child ?? ""]),
      [
        ["Services", "dropdown", "Web apps"],
        ["Demo Panel", "link", ""],
      ],
    );
  });

  it("claims pairwise coverage only for a real combination of wrong fields", () => {
    assert.ok(isRealPairwise({ id: "pair1", title: 'Contact form on /: combination 1 (name empty, email "name@", message filled in)' }));
    assert.ok(!isRealPairwise({ id: "pair2", title: "Contact form on /: combination 2 (name empty, email empty, message filled in)" }));
    assert.ok(!isRealPairwise({ id: "combo-name", title: "Contact form on /: leave the name empty" }));
  });

  it("every task kind has a real fix, and an unknown one still gets steps", () => {
    for (const k of ["form-timeout", "refresh-after-submit", "back-after-submit", "session-timeout", "crm-duplicates", "crm-search", "crm-export", "crm-import", "crm-pipeline", "crm-bulk", "crm-notes", "crm-notify", "crm-field-rules", "crm-dashboard", "crm-privacy", "book-meeting", "contact-validation"]) {
      assert.ok(TASK_FIXES[k]?.steps.length > 40, `no fix for ${k}`);
    }
    assert.equal(humanPatternFix("ai-tester:crm-duplicates")?.steps, TASK_FIXES["crm-duplicates"].steps);
    assert.ok(humanPatternFix("ai-tester:something-new")?.steps);
  });

  it("the scripts run in the page parse (a single \\s in a template string once emptied every form message)", () => {
    for (const [name, js] of Object.entries({ MESSAGES_JS, SCREEN_JS, FILL_JS })) {
      assert.doesNotThrow(() => new vm.Script(js), name);
    }
    assert.match(MESSAGES_JS, /\\s/, "the regular expressions keep their backslashes");
  });
});

describe("round 9, E: test plan and requirements", () => {
  it("drafts a plan from the product type and the last test, which the owner can edit", () => {
    const p = draftPlan("crm", "Demo CRM", { tasks: [{ kind: "login", title: "Sign in", status: "passed" }, { kind: "search", title: "Search", status: "failed" }], problems: [{ title: "Dashboard is slow", severity: "high" }] });
    assert.equal(p.draft, true);
    assert.match(p.journeys, /^Sign in$/m);
    assert.match(p.risks, /Failed in the last test: Search/);
    assert.match(p.risks, /Seen in the last test: Dashboard is slow/);
    assert.ok(p.users.length > 0);
  });

  it("cleans the owner's edit and refuses an empty plan", () => {
    assert.throws(() => cleanPlan({}), /empty/);
    assert.throws(() => cleanPlan("x"), /purpose/);
    const p = cleanPlan({ purpose: "A CRM for sales teams", journeys: "- Add a lead\n- add a lead\n2) Move a lead to Won", risks: "Duplicate leads", requirements: "" }, "Lucky");
    assert.equal(p.journeys, "Add a lead\nMove a lead to Won");
    assert.equal(p.by, "Lucky");
    assert.equal(p.draft, undefined);
    assert.deepEqual(planLines("abc\n\n- Add lead\nadd LEAD\nx"), ["abc", "Add lead"]);
  });

  it("turns the plan into goals for the exploratory agent: journeys first, then risks", () => {
    const goals = planGoals({ purpose: "", users: "", journeys: "Add a lead\nMove a lead to Won\nExport leads", risks: "Duplicate leads\nSeen in the last test: X", requirements: "" });
    assert.match(goals[0], /^Journey: Add a lead\. /);
    assert.match(goals[1], /^Risk: Duplicate leads\. /);
    assert.ok(!goals.some((g) => /Seen in the last test/.test(g)));
    assert.deepEqual(planGoals(undefined), []);
  });

  it("turns pasted requirements into tests with expected results, and says which need a person", () => {
    const r = requirementPreview('- Searching for "invoice" shows results\n- The /pricing page opens\n- It should feel modern');
    assert.equal(r.length, 3);
    assert.equal(r[0].manual, false);
    assert.match(r[0].expected, /invoice/);
    assert.equal(r[1].manual, false);
    assert.match(r[1].expected, /\/pricing/);
    assert.equal(r[2].manual, true);
    assert.match(r[2].how, /Needs manual check/);
    assert.equal(requirementPreview("It should feel modern", true)[0].manual, false, "with an AI model it becomes a goal");
  });
});

describe("round 9, E: decide()", () => {
  const screen = (x: Partial<Screen>): Screen => ({ url: "http://x.test/", title: "Page", heading: "Welcome", text: "Welcome to our shop. Our Pricing plans start at ₹499.", shown: 40, status: 200, ...x });

  it("judges the screen first: an error page, a blank screen, a spinner", () => {
    assert.equal(screenJudge(screen({ heading: "404 Not Found", status: 404 }))?.verdict, "failed");
    assert.equal(screenJudge(screen({ heading: "Page not found", status: 200 }))?.verdict, "blocked");
    assert.equal(screenJudge(screen({ text: "", shown: 2 }))?.verdict, "blocked");
    assert.equal(screenJudge(screen({ spinner: "Loading" }))?.verdict, "blocked");
    assert.equal(screenJudge(screen({})), undefined);
  });

  it("then the goal's quoted words, then what the steps said", () => {
    assert.deepEqual(quotedWords('Find "Pricing" and "Contact"', "“Thank you”"), ["Pricing", "Contact", "Thank you"]);
    assert.equal(decideByRules({ goal: 'Find "Pricing"', screen: screen({}) }).verdict, "passed");
    assert.equal(decideByRules({ goal: 'Find "Careers"', screen: screen({}) }).verdict, "failed");
    assert.equal(decideByRules({ goal: "Look around", said: "failed" }).verdict, "failed");
    assert.equal(decideByRules({ goal: "Look around" }).verdict, "undecided");
  });

  it("without a model that can see, decide() keeps the rules' answer", async () => {
    assert.equal((await decide({ goal: 'Find "Pricing"', screen: screen({}) })).by, "rules");
    assert.equal((await decide({ goal: "Look around" })).verdict, "undecided");
  });
});

describe("round 9, E: test data and state tests", () => {
  it("has good and wrong values for every field type", () => {
    for (const k of Object.keys(TEST_DATA) as DataField[]) {
      assert.ok(TEST_DATA[k].good.length >= 1, `${k} good`);
      assert.ok(TEST_DATA[k].bad.length >= 2, `${k} bad`);
      for (const v of TEST_DATA[k].bad) assert.ok(v.says.length > 3, `${k}: ${v.value}`);
    }
    assert.equal(badValues("phone", 2).length, 2);
    assert.ok(badValues("email", 4).every((v) => !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(v.value)), "the wrong emails are wrong");
  });

  it("session timeout: a message to sign in again passes, a blank or an error screen fails, anything else is checked by a person", () => {
    const d = (finalText: string, pageErrors: string[] = []) => ({ finalText, finalUrl: "http://x.test/app/reports", pageErrors });
    assert.equal(sessionVerdict(d("Your session has expired. Please sign in again."), "").status, "passed");
    assert.equal(sessionVerdict(d(""), "").status, "failed");
    assert.equal(sessionVerdict(d("Something went wrong. Please try later."), "").status, "failed");
    assert.equal(sessionVerdict(d("Reports: attendance 96% this month"), "Signed out, but the reports page still showed").status, "blocked");
  });

  it("retry on a classic form that showed the server's 500 page is not needed (Back covers it)", () => {
    const v = retryFormVerdict({ simulated: true, stopped: [], messages: [], seen: [], during: [], finalText: "500 Internal Server Error" } as never, { text: "Press Send", error: "Could not find the form's Send button" }, "Could not find the form's Send button");
    assert.equal(v.status, "skipped");
  });

  it("refresh after a classic form's made-up answer is not checked in test mode, never a bug", () => {
    const tc: TestCase = { id: "refresh-form", kind: "refresh-after-submit", title: "Refresh after sending", why: "", url: "http://x.test/contact", steps: [{ do: "fake-success" }, { do: "reload" }], expected: "", severity: "low", by: "rules", testMode: true };
    const d = { steps: [{ text: "Refresh the page (F5)", ok: true }], outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], messages: [], stopped: [], during: [], seen: [], finalText: "Thank you", finalUrl: "http://x.test/contact", sends: ["POST http://x.test/contact", "POST http://x.test/contact"], resent: ["POST http://x.test/contact"], docSend: true, simulated: true, afterNav: { url: "http://x.test/contact", status: 200, text: "Thank you" } };
    const v = judge(tc, d as never);
    assert.equal(v.status, "skipped");
    assert.match(v.actual, /^Not checked in test mode: this is a classic form/);
    // A form that sends without leaving the page and sends again on refresh is a real (low) bug.
    const js = judge(tc, { ...d, docSend: false } as never);
    assert.equal(js.status, "failed");
    assert.equal(js.severity, "low");
  });
});

describe("round 9, E: CRM suite helpers", () => {
  it("reads the record type, numbers on a dashboard and the list's total", () => {
    assert.equal(entityOf({ url: "http://x.test/leads", heading: "Leads", title: "Leads · CRM" }), "leads");
    assert.equal(numberNear("Leads 12 · Deals 3 · Won 1", "Leads"), 12);
    assert.equal(numberNear("Deals 3", "Leads"), undefined);
    assert.equal(listTotal("Showing 1-10 of 42 leads"), 42);
  });

  it("dashboard numbers against the records: the same is a pass; a steady gap, or a number that did not follow, is checked by a person", () => {
    assert.equal(dashboardVerdict("leads", { dash: 7, list: 7 }, { dash: 8, list: 8 }).status, "passed");
    assert.equal(dashboardVerdict("leads", { dash: 10, list: 7 }, { dash: 11, list: 8 }).status, "blocked");
    assert.match(dashboardVerdict("leads", { dash: 7, list: 7 }, { dash: 7, list: 8 }).actual, /^Needs manual check: .*stayed at 7/);
    const csv = importCsv("GLV test abc", "glv@example.com");
    assert.match(csv, /GLV test abc/);
    assert.match(csv, /glv@example\.com/);
  });
});

describe("round 9, E: release summary", () => {
  const r = { agentStats: [], tools: [], pages: [], scores: { seo: 90, functional: 80 }, findings: [], manual: [] } as never;
  const bug = (severity: string, confidence?: string) => ({ id: "B1", title: `A ${severity} bug`, severity, ...(confidence ? { confidence } : {}) }) as never;

  it("Go with nothing found, Go with risks for Mediums and unconfirmed Highs, No-go for a Critical or a confirmed High", () => {
    assert.equal(releaseSummary(r, []).decision, "go");
    assert.equal(releaseSummary(r, [bug("medium")]).decision, "go-with-risks");
    assert.equal(releaseSummary(r, [bug("high", "medium")]).decision, "go-with-risks");
    assert.equal(releaseSummary(r, [bug("high", "high")]).decision, "no-go");
    assert.equal(releaseSummary(r, [bug("critical")]).decision, "no-go");
  });

  it("lists the plan's risks and says which were not covered", () => {
    const s = releaseSummary(r, [], { purpose: "", users: "", journeys: "", risks: "Payments fail at checkout", requirements: "" });
    const risk = s.risks.find((x) => /Payments/.test(x.risk));
    assert.match(risk?.status ?? "", /^Not covered/);
    assert.equal(s.decision, "go-with-risks");
  });
});

describe("round 9, F: known-bug site", () => {
  const card = (x: Partial<Scorecard>): Scorecard => ({ at: "2026-12-09T10:00:00Z", planted: 2, found: [], missed: [], traps: 1, falseAlarms: [], ms: 1000, ...x });
  const seen = (c: Scorecard, findings: string[] = [], tasks: Record<string, string> = {}): RunSeen => ({ card: c, findings, tasks });

  it("repeat runs: anything that changed between runs is flaky; a bug counts only if every run found it", () => {
    const planted = scoreBenchmark([]).missed.slice(0, 2);
    const a = card({ found: planted, missed: [], checks: [{ name: "Sign-in", ok: true, detail: "ok" }] });
    const b = card({ found: [planted[0]], missed: [planted[1]], falseAlarms: [{ trap: "/menu: x", finding: "Hidden links" }], checks: [{ name: "Sign-in", ok: false, detail: "it did not sign in" }] });
    const m = mergeRuns([seen(a, ["/ perf:lcp", "/a seo:x"], { "/: Menu": "passed" }), seen(b, ["/ perf:lcp"], { "/: Menu": "blocked" })]);
    assert.equal(m.runs, 2);
    assert.ok(m.missed.includes(planted[1]));
    assert.ok(!m.found.includes(planted[1]));
    assert.equal(m.falseAlarms.length, 1);
    assert.equal(m.checks?.[0].ok, false);
    assert.equal(m.checks?.[0].detail, "it did not sign in");
    const what = (m.flaky ?? []).map((x) => `${x.what}: ${x.seen}`);
    assert.ok(what.some((x) => x.startsWith(`Planted bug ${planted[1]}: found in 1 of 2`)), what.join("\n"));
    assert.ok(what.some((x) => /^False alarm .*raised in 1 of 2/.test(x)));
    assert.ok(what.some((x) => /^Check: Sign-in: passed 1, failed 1/.test(x)));
    assert.ok(what.some((x) => x === "Finding /a seo:x: reported in 1 of 2 runs"));
    assert.ok(what.some((x) => /^AI tester task \/: Menu: passed 1, blocked 1 of 2 runs/.test(x)));
    assert.ok(!what.some((x) => /perf:lcp/.test(x)), "the same every time is not flaky");
    assert.equal(mergeRuns([seen(a)]), a);
  });

  it("a site-wide trap counts on any page", () => {
    const s = scoreBenchmark([f({ rule: "seo:nap-phone-mismatch", severity: "low", title: "The phone number differs between pages", pageUrl: "http://127.0.0.1/terms" })]);
    assert.ok(s.falseAlarms.some((x) => /style\.css/.test(x.trap)));
  });

  it("the menu check wants Services and Demo Panel, not the footer's links", () => {
    const c = (title: string, status: CaseResult["status"] = "passed") => ({ kind: "main-menu", url: "http://127.0.0.1:1/nav-dropdown", title, actual: "", steps: [], status }) as unknown as CaseResult;
    assert.equal(menuCheck([c("Main menu: Services (dropdown), Demo Panel, Work, About")]).ok, true);
    assert.equal(menuCheck([c("Main menu: Work, Products, About, Careers, Insights")]).ok, false);
    assert.equal(menuCheck([]).ok, false);
  });

  it("human comparison: a bug on two pages matches a line for each page; a broken link matches the page that links to it", () => {
    const bug = (x: Record<string, unknown>) => ({ id: "B", key: "csp-violation|x", title: "1 Content-Security-Policy violation(s)", severity: "medium", category: "security", pages: ["http://s.test/csp-inline", "http://s.test/csp-connect"], why: "", steps: [], expected: "", actual: "", ...x }) as never;
    const list = {
      tester: "QA",
      at: "2026-12-09",
      bugs: [
        { page: "/csp-inline", text: "Console error: the script is blocked by the Content Security Policy" },
        { page: "/csp-connect", text: "Console error: a call blocked by the CSP connect-src rule" },
        { page: "/broken", text: "Download our brochure link is broken (page not found)" },
        { page: "/tools/broken-merge", text: "Merge tool leaves out a file: 4 pages instead of 6" },
        { page: "/about", text: "About page says almost nothing about the team" },
      ],
    };
    const c = compareWithHuman(list, [
      bug({}),
      bug({ id: "C", key: "page-error-status|x", title: "Page returned HTTP 404", category: "functional", pages: ["http://s.test/this-page-does-not-exist"], why: "Visitors see an error instead of the page.", actual: "Page returned HTTP 404 (on /this-page-does-not-exist). Linked from /broken: fix or remove the link there." }),
      bug({ id: "D", key: "ai-tester:upload-convert|x", title: "Merge PDF files: upload 3 files, merge them, and check the result: failed", category: "functional", pages: ["http://s.test/tools/broken-merge"] }),
    ]);
    assert.equal(c.counts.both, 4, JSON.stringify(c.onlyHuman));
    assert.deepEqual(c.onlyHuman.map((h) => h.page), ["/about"]);
    assert.equal(c.counts.onlyTool, 0);
  });

  it("the CRM check: nothing fails on a good copy, every planted bug is found on the other", () => {
    const r = (id: string, status: CaseResult["status"]) => ({ id, status, title: id, actual: "" }) as unknown as CaseResult;
    const goodRuns = { results: [r("crm-dup", "passed"), r("crm-bulk", "passed")], leftovers: [], before: 6, after: 6 };
    const buggy = { results: [r("crm-dup", "failed"), r("crm-rules", "failed"), r("crm-pipeline", "failed"), r("crm-bulk", "failed"), r("crm-dashboard", "blocked")], leftovers: [] };
    assert.deepEqual(judgeCrm(goodRuns, buggy).map((x) => x.ok), [true, true]);
    assert.deepEqual(judgeCrm({ ...goodRuns, leftovers: ["GLV test 1"] }, { ...buggy, results: buggy.results.slice(1) }).map((x) => x.ok), [false, false]);
  });
});
