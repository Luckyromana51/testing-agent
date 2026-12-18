import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { after, before, describe, it } from "node:test";
import { chromium, type Browser } from "playwright";
import { CSP_WATCH } from "../src/agents/web/console-clean.js";
import { FRICTION_JS, frictionOf } from "../src/agents/web/friction.js";
import { isVersioned } from "../src/agents/web/handbook-web.js";
import { hasSummary } from "../src/agents/web/india.js";
import { cspFindings } from "../src/agents/web/signals.js";
import { readabilityAgent } from "../src/agents/web/ui.js";
import { PLANTED } from "../src/benchmark/index.js";
import { bugList, expectedFor } from "../src/bugs.js";
import { CHECKS_VERSION, correctionFor } from "../src/corrections.js";
import { familyOf } from "../src/group.js";
import { compareWithHuman, parseHumanList } from "../src/human-compare.js";
import { createApp } from "../src/server.js";
import { compareHistory, type BugSnap, type SiteSnapshot } from "../src/history.js";
import { onlyDemoFiles } from "../src/infra-noise.js";
import { classifyReason } from "../src/outcomes.js";
import { releaseSummary } from "../src/release.js";
import { COMPONENTS_JS } from "../src/tester/discover.js";
import { outside } from "../src/tester/features.js";
import { acceptVerdict, FORM_JS, validationVerdict, type FormState, type RawField } from "../src/tester/forms.js";
import { riskRank, runAiTester } from "../src/tester/index.js";
import { rulesBrain } from "../src/tester/llm.js";
import { startKnownBugSite } from "../src/benchmark/site.js";
import { MARK_BANNER_JS } from "../src/tester/runner.js";
import { readLighthouseRuns } from "../src/tools/lighthouse.js";
import { activeMail, lookalikeRisk, parkedBy } from "../src/tools/lookalike.js";
import { publicDemo, subdomainProblems } from "../src/tools/surface.js";
import type { Finding, Project, Run } from "../src/types.js";

/*
 * Round 10 (Lucky, 11 December 2026): form tests that read the field under test, console and CSP
 * errors after consent, honest lookalike and release rules, versioned file names, Lighthouse, demo
 * galleries, "Removed (false alarm)" apart from "Fixed", the privacy card, text and layout, and the
 * new boundary, positive and usability checks.
 */

const f = (x: Partial<Finding>): Finding => ({ category: "functional", rule: "x", severity: "medium", title: "T", detail: "", pageUrl: "http://site.test/", ...x }) as Finding;

const field = (x: Partial<RawField>): RawField => ({
  i: 0,
  key: "x",
  tag: "INPUT",
  type: "text",
  name: "x",
  id: "",
  label: "X",
  placeholder: "",
  autocomplete: "",
  required: true,
  minlength: 0,
  maxlength: 0,
  pattern: "",
  min: "",
  max: "",
  options: [],
  value: "",
  checked: false,
  shown: true,
  disabled: false,
  valid: true,
  msg: "",
  marked: false,
  own: "",
  ...x,
});

describe("round 10, 1-2: form tests read the field under test", () => {
  const glv = (over: Partial<Record<string, Partial<RawField>>>): FormState => ({
    found: true,
    novalidate: true,
    banners: [],
    fields: [
      field({ key: "name", name: "name", label: "Your name", ...over.name }),
      field({ key: "email", name: "email", type: "email", label: "Email address", ...over.email }),
      field({ key: "budget", name: "budget", tag: "SELECT", type: "select", label: "What are you planning?", ...over.budget }),
      field({ key: "message", name: "message", tag: "TEXTAREA", type: "textarea", label: "Message", ...over.message }),
    ],
  });

  it("passes only on the message of the field under test", () => {
    const d = { form: glv({ email: { marked: true, own: "Enter a valid email address." } }) };
    assert.equal(validationVerdict(["email"], d)?.status, "passed");
    assert.match(validationVerdict(["email"], d)!.actual, /email field: "Enter a valid email address\."/);
  });

  it("a message at another field (the Budget list) is not a pass", () => {
    const d = { form: glv({ budget: { marked: true, own: "Please select an item in the list." } }) };
    const v = validationVerdict(["message"], d)!;
    assert.equal(v.status, "blocked");
    assert.match(v.actual, /^Could not test: the form stopped at the "What are you planning\?" field/);
    assert.match(v.actual, /A message at another field is not a pass/);
  });

  it("a form that stops only at the email code is Needs manual check", () => {
    const d = { form: { ...glv({ email: { marked: true, own: "Email verification is pending." } }), banners: ["Verify your email before submitting."] } };
    const v = validationVerdict(["name"], d)!;
    assert.equal(v.status, "blocked");
    assert.match(v.actual, /^Needs manual check/);
  });

  it("a positive test fails only when the valid value is refused at its own field", () => {
    const ok = acceptVerdict(["email"], { form: glv({ email: { value: "rahul.mehta@example.co.in" }, budget: { marked: true, own: "Please select an item in the list." } }) })!;
    assert.equal(ok.status, "passed");
    const bad = acceptVerdict(["email"], { form: glv({ email: { value: "rahul.mehta@example.co.in", marked: true, own: "Enter a valid email address." } }) })!;
    assert.equal(bad.status, "failed");
    assert.equal(acceptVerdict(["phone"], { form: glv({}) })?.status, "blocked", "no such field: could not test");
  });

  it("boundary values one step outside a number or date range", () => {
    assert.equal(outside({ type: "number", min: "1", max: "10" }, "min"), "0");
    assert.equal(outside({ type: "number", min: "1", max: "10" }, "max"), "11");
    assert.equal(outside({ type: "date", min: "2026-01-01", max: "" }, "min"), "2025-12-31");
    assert.equal(outside({ type: "date", min: "", max: "" }, "max"), undefined);
  });

  it("risky tasks run first: forms with people's data, sign-in, money, consent, then the rest", () => {
    assert.ok(riskRank("contact-validation") < riskRank("login"));
    assert.ok(riskRank("login") < riskRank("cart-coupon"));
    assert.ok(riskRank("cart-coupon") < riskRank("cookie-banner"));
    assert.ok(riskRank("cookie-banner") < riskRank("main-menu"));
  });
});

describe("round 10, 3: console and CSP after consent", () => {
  it("Chrome's two lines for one blocked call are one line", () => {
    const list = cspFindings("http://site.test/", [
      { text: "Connecting to 'https://x.cloud.run/e' violates the following Content Security Policy directive: \"connect-src 'self'\". The action has been blocked.", source: "http://site.test/" },
      { text: "Fetch API cannot load https://x.cloud.run/e. Refused to connect because it violates the document's Content Security Policy.", source: "http://site.test/" },
    ]);
    assert.equal(list.length, 1);
    assert.equal(list[0].count, 1);
    assert.match(list[0].evidence ?? "", /Blocked address: https:\/\/x\.cloud\.run\/e/);
  });

  it("the known-bug site has a consent-only tag blocked by CSP", () => {
    assert.ok(PLANTED.some((p) => p.page === "/consent-tags" && p.expect.test("csp-violation")));
  });
});

describe("round 10, 4: lookalike domains and the release decision", () => {
  const l = { name: "lvinfotechsolutions.com", addresses: ["76.223.105.230"], mx: ["mailstore1.secureserver.net", "smtp.secureserver.net"] };
  it("a GoDaddy parked page with GoDaddy's default mail is Medium", () => {
    assert.equal(parkedBy("", [], l.addresses), "GoDaddy");
    assert.equal(activeMail(l, ["v=spf1 include:secureserver.net -all"], true), false);
    assert.equal(activeMail(l, ["v=spf1 include:secureserver.net -all"], false), false, "a registrar's default records are not working mail");
    const r = lookalikeRisk(l, ["1.2.3.4"], { opened: true, parked: "GoDaddy" }, false)!;
    assert.equal(r.severity, "medium");
    assert.match(r.why, /registrar's default/);
  });
  it("own mail servers and a real sending record on a domain that is not parked are High", () => {
    const own = { name: "glv-support.in", addresses: ["5.6.7.8"], mx: ["mx1.mail-provider.example"] };
    assert.equal(activeMail(own, ["v=spf1 include:_spf.mail-provider.example -all"], false), true);
    assert.equal(lookalikeRisk(own, ["1.2.3.4"], { opened: true }, true)?.severity, "high");
  });
  it("a risk outside the release (someone else's domain) never causes No-go alone", () => {
    const r = { agentStats: [], tools: [], pages: [], scores: { security: 80 }, findings: [] } as never;
    const s = releaseSummary(r, [{ id: "B-1", title: "lvinfotechsolutions.com looks like glvinfotechsolutions.com", severity: "high", confidence: "high", outside: true }]);
    assert.notEqual(s.decision, "no-go");
    assert.equal(s.outside.length, 1);
    assert.ok(s.reasons.some((x) => /outside this release/.test(x)));
  });
  it("a lookalike bug is marked as outside the release", () => {
    const bugs = bugList({ id: "r", result: { startUrl: "https://glvinfotechsolutions.com/", pages: [], findings: [f({ rule: "lookalike:registered", category: "security", title: "lvinfotechsolutions.com looks like glvinfotechsolutions.com", pageUrl: "https://glvinfotechsolutions.com/" })] } as never });
    assert.equal(bugs[0].outside, true);
  });
});

describe("round 10, 5-6: versioned files and Lighthouse", () => {
  it("folder versions, query strings and hashes are versioned", () => {
    assert.equal(isVersioned("https://glvinfotechsolutions.com/assets/glv-sitewide-v6.20/sitewide.css"), true);
    assert.equal(isVersioned("https://glvinfotechsolutions.com/assets/glv-navigation-v6.21.0/navigation.css"), true);
    assert.equal(isVersioned("https://a.test/app.3f9a1c2b.js"), true);
    assert.equal(isVersioned("https://a.test/site.css?v=2"), true);
    assert.equal(isVersioned("https://a.test/assets/main.css"), false);
    assert.equal(isVersioned("https://a.test/assets/bootstrap-bundle.js"), false);
  });
  it("Lighthouse 13's checklist audits (rows in an object) do not stop the check", () => {
    const lhr = {
      categories: { performance: { title: "Performance", score: 0.97, auditRefs: [{ id: "document-latency-insight", weight: 0 }] } },
      audits: { "document-latency-insight": { id: "document-latency-insight", title: "Document request latency", score: 0, scoreDisplayMode: "metricSavings", details: { type: "checklist", items: { noRedirects: { label: "Avoids redirects", value: true } } } } },
    };
    assert.doesNotThrow(() => readLighthouseRuns([lhr as never], "https://a.test/", "phone"));
  });
  it("a crash is Could not test, never Not applicable", () => {
    assert.equal(classifyReason("((intermediate value) ?? []).map is not a function"), "could-not-test");
    assert.equal(classifyReason("Could not test: Lighthouse stopped with code 1"), "could-not-test");
    assert.equal(classifyReason("Not applicable: no audio, video or live call was found on the 6 pages checked."), "not-applicable");
  });
});

describe("round 10, 7-10: demo gallery, honest history, privacy card, text", () => {
  it("a public demo gallery is a Low note with its own fix text and steps", () => {
    assert.equal(publicDemo({ name: "demo.glvinfotechsolutions.com", title: "Demo gallery" }), true);
    assert.equal(publicDemo({ name: "demo.shop.test", body: '<input type="password">' }), false);
    const p = subdomainProblems({ name: "demo.glvinfotechsolutions.com", cname: [], addresses: ["1.1.1.1"], status: 200, title: "Demo gallery" });
    assert.equal(p[0].rule, "surface:demo-host");
    assert.equal(p[0].severity, "low");
    assert.ok(!/staging, test or admin host/i.test(p[0].detail));
    assert.ok(p[0].steps?.length);
    const s = subdomainProblems({ name: "staging.glvinfotechsolutions.com", cname: [], addresses: ["1.1.1.1"], status: 200, title: "Staging" });
    assert.equal(s[0].rule, "surface:exposed-non-production");
  });

  it("a bug gone because its check was corrected is Removed (false alarm), not Fixed", () => {
    const b: BugSnap = { id: "B-AAAAAA", key: "content:broken-value|undefined", title: 'The page shows "undefined"', severity: "medium", rules: ["content:broken-value@/"] };
    const c: BugSnap = { id: "B-BBBBBB", key: "seo:no-title", title: "No title", severity: "low", rules: ["seo:no-title@/"] };
    const old = (runId: string, checks?: number): SiteSnapshot => ({ runId, at: "", host: "a.test", product: "website", bugs: [b, c], ...(checks ? { checks } : {}) });
    const cmp = compareHistory([], [{ runId: "2", at: "", host: "a.test", product: "website", bugs: [], checks: CHECKS_VERSION }, old("1", 8)])!;
    assert.deepEqual(cmp.corrected.map((x) => x.id), ["B-AAAAAA"]);
    assert.deepEqual(cmp.fixed.map((x) => x.id), ["B-BBBBBB"]);
    assert.equal(correctionFor(["content:broken-value@/"], CHECKS_VERSION), undefined, "seen by the same version: not a correction");
  });

  it("the privacy card holds only missing items; length is a readability note", () => {
    assert.equal(familyOf({ rule: "dpdp:notice-no-grievance", title: "" })?.key, "privacy-notice");
    assert.equal(familyOf({ rule: "dpdp:notice-readability", title: "" }), undefined);
    assert.equal(familyOf({ rule: "dpdp:english-only", title: "" }), undefined);
    assert.equal(hasSummary("Privacy notice. Summary: we collect your name and email to reply."), true);
    assert.equal(hasSummary("Privacy notice. ".repeat(10)), false);
  });

  it("a slow page's Should be names the main content element, never a CDN", () => {
    const bugs = bugList({ id: "r", result: { startUrl: "https://a.test/", pages: [], findings: [f({ rule: "perf:lcp", category: "performance", title: "Main content appears after 2.9 s", pageUrl: "https://a.test/", lcpElement: "img.glv-particle-poster" }), f({ rule: "perf:no-cdn", category: "performance", title: "No CDN", pageUrl: "https://a.test/" })] } as never });
    const slow = bugs.find((x) => /slow|Main content/i.test(x.title))!;
    assert.match(slow.expected, /img\.glv-particle-poster/);
    assert.ok(!/CDN/.test(slow.expected));
  });

  it("a host name keeps its small letter", () => {
    // Round 12: surface:exposed-non-production has a hand-written line now; a made-up one still keeps the host's letters.
    assert.match(expectedFor("x", "x:host-open", "demo.glvinfotechsolutions.com is open to everyone") ?? "", /^demo\./);
  });

  it("files only from a library's /examples/ folder are not the site's bugs", () => {
    assert.equal(onlyDemoFiles({ pageUrl: "https://a.test/examples/chart.html" }, "https://a.test/"), true);
    assert.equal(onlyDemoFiles({ pageUrl: "https://a.test/", evidence: "https://a.test/vendor/examples/old.js (jQuery 1.8)" }, "https://a.test/"), true);
    assert.equal(onlyDemoFiles({ pageUrl: "https://a.test/", evidence: "https://a.test/js/app.js" }, "https://a.test/"), false);
    assert.equal(onlyDemoFiles({ pageUrl: "https://a.test/examples/x.html" }, "https://a.test/examples/"), false, "a test that starts there keeps them");
  });

  it("form friction: several asks before an enquiry can be sent", () => {
    assert.deepEqual(frictionOf({ required: 4, fields: 5, emailCode: false, captcha: false, enquiry: true, what: "Contact" }), []);
    assert.equal(frictionOf({ required: 6, fields: 8, emailCode: true, captcha: true, enquiry: true, what: "Start a project" }).length, 2);
    assert.deepEqual(frictionOf({ required: 9, fields: 9, emailCode: false, captcha: false, enquiry: false, what: "Sign up" }), [], "only enquiry forms");
  });

  it("every in-page script parses", () => {
    for (const [name, src] of Object.entries({ MARK_BANNER_JS, FORM_JS, CSP_WATCH, FRICTION_JS, COMPONENTS_JS })) assert.doesNotThrow(() => new vm.Script(String(src)), name);
  });
});

describe("round 10, in a browser", () => {
  let browser: Browser;
  before(async () => {
    browser = await chromium.launch();
  });
  after(async () => {
    await browser.close();
  });

  it("a form's own terms box is not the cookie banner; the real banner is", async () => {
    const page = await browser.newPage();
    await page.setContent(`<form><div class="glv-lead-consent" role="group" aria-label="Website terms"><label><input type="checkbox" required> I agree to the Terms &amp; Conditions.</label></div><input type="email" name="email"><button>Send</button></form><aside class="glv-cookie-choice" aria-label="Privacy choices"><a href="/privacy">Optional cookies</a><button type="button">Reject</button><button type="button" aria-label="Accept optional analytics and advertising cookies">Accept</button></aside>`);
    assert.equal(await page.evaluate(MARK_BANNER_JS), 1);
    assert.equal(await page.locator("[data-glv-banner]").getAttribute("class"), "glv-cookie-choice");
    await page.close();
  });

  it("line length is measured by width and words, so a normal Hindi column passes", async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    const hindi = "हम आपके व्यवसाय के लिए वेबसाइट, ऐप और सीआरएम बनाते हैं और उनका परीक्षण करते हैं ताकि आपके ग्राहक को हर बार अच्छा अनुभव मिले। ".repeat(8);
    const eng = "We build websites, apps and CRMs for growing teams and test them so every customer gets a good experience every time they visit. ".repeat(8);
    await page.setContent(`<p style="width:760px;font-size:17px">${hindi}</p><p style="max-width:70ch;font-size:16px">${eng}</p>`);
    assert.deepEqual(await readabilityAgent.run({ page, url: "http://x/" } as never), []);
    await page.setContent(`<p style="width:1300px;font-size:16px">${eng}</p>`);
    const out = await readabilityAgent.run({ page, url: "http://x/" } as never);
    assert.equal(out.length, 1);
    assert.match(out[0].evidence ?? "", /words a line/);
    await page.close();
  });
});

describe("round 10, part 5: an answer key for a known-bug test site", () => {
  const bug = (id: string, title: string, key: string, pages: string[]) => ({ id, key, title, severity: "medium", priority: "P3", category: "accessibility", pages, why: "", steps: [], expected: "", actual: "" }) as unknown as import("../src/bugs.js").Bug;
  it('reads "Not a bug:" lines as known-good cases', () => {
    const list = parseHumanList("Image has no alt text /images\nNot a bug: the hidden honeypot field on the contact form /contact\nOK: long privacy notice with a summary /privacy\nOK button does nothing /cart");
    assert.deepEqual(
      list.map((h) => [h.text, Boolean(h.good)]),
      [
        ["Image has no alt text", false],
        ["the hidden honeypot field on the contact form", true],
        ["long privacy notice with a summary", true],
        ["OK button does nothing", false],
      ],
    );
  });
  it("counts found, missed and false alarms against the key", () => {
    const key = { tester: "Answer key", at: "2026-12-11", kind: "key" as const, bugs: parseHumanList("Image has no alt text /images\nContact form accepts a wrong email /contact\nNot a bug: form field without a label is a hidden honeypot /contact") };
    const c = compareWithHuman(key, [bug("A", "Image has no alt text", "axe:image-alt|img", ["https://k.test/images"]), bug("B", "Form field has no label", "axe:label|input", ["https://k.test/contact"]), bug("C", "Page title is too short", "seo:title-short|t", ["https://k.test/"])]);
    assert.equal(c.kind, "key");
    assert.deepEqual(c.both.map((x) => x.bug.id), ["A"]);
    assert.deepEqual(c.onlyHuman.map((h) => h.text), ["Contact form accepts a wrong email"]);
    assert.deepEqual(c.falseAlarms.map((x) => x.bug.id), ["B"]);
    assert.deepEqual(c.onlyTool.map((b) => b.id), ["C"]);
    assert.deepEqual(c.counts, { human: 2, good: 1, tool: 3, both: 1, onlyHuman: 1, onlyTool: 1, falseAlarms: 1 });
  });
  it("keeps the key with the project and scores every test of it", async () => {
    process.env.AUTH_DISABLED = "1";
    const dir = await mkdtemp(path.join(tmpdir(), "glv-r10-key-"));
    const { app, stores } = await createApp({ dataDir: dir });
    try {
      stores.projects.save({ id: "pk", key: "KB", name: "Known bugs", type: "website", target: { url: "https://k.test/" }, schedule: "off", createdAt: "2026-12-01T00:00:00Z", issueSeq: 0 } as unknown as Project);
      const run = (id: string, at: string, findings: Finding[]): Run =>
        ({
          id,
          projectId: "pk",
          url: "https://k.test/",
          status: "done",
          createdAt: at,
          finishedAt: at,
          progress: [],
          result: { startUrl: "https://k.test/", startedAt: at, finishedAt: at, pages: [{ url: "https://k.test/images", status: 200, title: "", loadMs: 1 }], findings, scores: { functional: 100, accessibility: 90, seo: 100, security: 100, performance: 100, mobile: 100 }, overallScore: 95 },
        }) as unknown as Run;
      const alt: Finding = { id: "f1", category: "accessibility", severity: "medium", title: "Image has no alt text", detail: "", pageUrl: "https://k.test/images", rule: "axe:image-alt", agent: "web.accessibility" } as Finding;
      stores.runs.save(run("k1", "2026-12-10T00:00:00Z", []));
      stores.runs.save(run("k2", "2026-12-11T00:00:00Z", [alt]));
      const call = async (id: string, method: "GET" | "POST", payload?: object) => (await app.inject({ method, url: `/api/runs/${id}/human-compare`, remoteAddress: "127.0.0.1", ...(payload ? { payload } : {}) })).json();
      const saved = await call("k2", "POST", { kind: "key", text: "Image has no alt text /images\nSearch shows nothing /search" });
      assert.equal(saved.compare.kind, "key");
      assert.equal(stores.projects.get("pk")?.answerKey?.bugs.length, 2);
      // The older test of the same project is scored against the same key.
      const older = await call("k1", "GET");
      assert.equal(older.compare.counts.both, 0);
      assert.equal(older.compare.counts.onlyHuman, 2);
      assert.deepEqual(
        older.perRelease.map((r: { runId: string; found: number; missed: number }) => [r.runId, r.found, r.missed]),
        [
          ["k2", 1, 1],
          ["k1", 0, 2],
        ],
      );
      assert.equal((await call("k2", "POST", { kind: "key", text: "" })).compare, null);
      assert.equal(stores.projects.get("pk")?.answerKey, undefined);
    } finally {
      delete process.env.AUTH_DISABLED;
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("round 10: a form whose Send stays greyed out until the email is verified", () => {
  it("says so once, and skips the form's other tasks with the reason, instead of 13 manual checks", { timeout: 300_000 }, async () => {
    process.env.ALLOW_PRIVATE_TARGETS = "1";
    const site = await startKnownBugSite();
    const browser = await chromium.launch();
    const dir = await mkdtemp(path.join(tmpdir(), "glv-r10-verify-"));
    try {
      const url = new URL("/verify-form", site.url).href;
      const { report } = await runAiTester({ startUrl: url, urls: [url], brain: rulesBrain, artifactsDir: path.join(dir, "a"), workDir: path.join(dir, "w"), log: () => {}, maxPages: 1, sendForms: true, aiPlan: false, review: false, explore: false, browser });
      const form = report.cases.filter((c) => /^(contact-|form-|double-submit|refresh-after|back-after|retry-after)/.test(c.kind));
      const blocked = form.filter((c) => c.status === "blocked");
      assert.equal(blocked.length, 1, blocked.map((c) => c.title).join("; "));
      assert.match(blocked[0].actual, /email verification needed/);
      assert.ok(form.filter((c) => c.status === "skipped" && /email is verified with a code/.test(c.actual)).length >= 10);
      assert.ok(!form.some((c) => c.status === "passed" || c.status === "failed"));
    } finally {
      await browser.close();
      await site.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("round 10, Part 3 E: traceability, sign-off and confidence per risk", () => {
  const r = (tasks: { title: string; status: string; kind?: string }[]) => ({ agentStats: [], tools: [{ id: "ai-tester", tasks }], pages: [], scores: { functional: 80 }, findings: [], manual: [] }) as never;
  const plan = { purpose: "", users: "", journeys: "", risks: "Payments fail at checkout\nSign-in breaks", requirements: '1. The home page shows "Book a call"\n- /pricing opens\nA third requirement nobody tested' };

  it("lists each requirement with the task made from it and that task's result", () => {
    const s = releaseSummary(r([{ title: 'Requirement 1: The home page shows "Book a call"', status: "passed", kind: "requirement" }, { title: "Signed in: Requirement 2: /pricing opens", status: "failed", kind: "requirement" }, { title: "Sign in with the test account", status: "passed", kind: "login" }]), [], plan);
    assert.deepEqual(
      s.trace?.map((t) => [t.requirement, t.result]),
      [
        ['The home page shows "Book a call"', "passed"],
        ["/pricing opens", "failed"],
        ["A third requirement nobody tested", "not run"],
      ],
    );
    assert.match(s.trace![1].test, /^Signed in: Requirement 2/);
    const req = s.signOff?.find((x) => /requirement/.test(x.item));
    assert.equal(req?.state, "open");
    assert.match(req?.item ?? "", /1 of 3/);
    assert.equal(s.signOff?.at(-1)?.state, "owner");
  });

  it("ticks the sign-off lines the results settle, and gives each risk a confidence level", () => {
    const s = releaseSummary(r([{ title: "Sign in with the test account", status: "passed", kind: "login" }]), [{ id: "B-1", title: "Checkout payments fail with a server error", severity: "high", confidence: "medium" }], plan);
    assert.equal(s.signOff?.find((x) => x.item === "No Critical bug is open")?.state, "done");
    assert.equal(s.signOff?.find((x) => x.item === "No confirmed High bug is open")?.state, "done");
    const open = s.risks.find((x) => x.status.startsWith("Open bug B-1"));
    assert.equal(open?.confidence, "medium");
    assert.equal(s.risks.find((x) => x.risk === "Sign-in breaks")?.confidence, "medium");
    assert.equal(s.risks.find((x) => x.risk === "Payments fail at checkout")?.confidence, "medium");
    const none = releaseSummary(r([]), [], { ...plan, risks: "Refunds are lost" });
    assert.equal(none.risks[0].confidence, "low");
    assert.equal(none.signOff?.find((x) => /risk in the test plan/.test(x.item))?.state, "open");
  });
});
