import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isStaticCall } from "../src/app/calls.js";
import { judgeSignIn, SIGNED_IN_PAGES, TESTER_PAGES, TRAPS } from "../src/benchmark/index.js";
import type { Bug } from "../src/bugs.js";
import { compareHistory, FIXED_AFTER, testedOf, type BugSnap, type SiteSnapshot } from "../src/history.js";
import { compareWithHuman, parseHumanList, similarity } from "../src/human-compare.js";
import { isInfraCookie, isInfraUrl } from "../src/infra-noise.js";
import { createApp } from "../src/server.js";
import { finalVerdict, REPEATS } from "../src/runner/recheck.js";
import { autoGoals, requirementCases, settleRequirement } from "../src/tester/features.js";
import { monkeyStep } from "../src/tester/explorer.js";
import { judge } from "../src/tester/flows.js";
import { secondMethod } from "../src/tester/index.js";
import type { RunData } from "../src/tester/runner.js";
import { DELETES, NEVER, NEVER_CLICK, NEVER_PAY } from "../src/tester/safety.js";
import type { CaseResult, PageInfo, SiteMap, TestCase } from "../src/tester/types.js";
import type { Run, ScanResult } from "../src/types.js";

/*
 * Round 7 (Lucky, December 2026): the pure parts of the fixes, quick to run on every push. The
 * browser parts run in the known-bug benchmark (test/known-bugs.test.ts) and the AI tester tests.
 */

const page = (url: string, extra: Partial<PageInfo> = {}): PageInfo => ({ url, title: "", kind: "other", purpose: "", components: [], heading: "", excerpt: "", ...extra });
const site = (pages: PageInfo[]): SiteMap => ({ startUrl: pages[0]?.url ?? "https://example.com/", purpose: "", pages, understoodBy: "rules" });
const data = (d: Partial<RunData> = {}): RunData => ({ steps: [], outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], stopped: [], tracking: [], messages: [], downloads: 0, finalUrl: "", finalText: "", ms: 0, ...d });
const tc = (kind: TestCase["kind"], extra: Partial<TestCase> = {}): TestCase => ({ id: "t1", kind, title: kind, why: "", url: "https://example.com/contact", steps: [], expected: "", severity: "medium", by: "rules", ...extra });

describe("round 7, 1: Cloudflare's own files and cookies", () => {
  it("knows Cloudflare's /cdn-cgi/ files and cookies are not the site's", () => {
    assert.ok(isInfraUrl("https://imgtopdftools.com/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"));
    assert.ok(isInfraUrl("https://challenges.cloudflare.com/turnstile/v0/api.js"));
    assert.ok(!isInfraUrl("https://imgtopdftools.com/merge-pdf"));
    for (const c of ["__cf_bm", "cf_clearance", "_cfuvid"]) assert.ok(isInfraCookie(c), c);
    assert.ok(!isInfraCookie("session_id"));
  });
  it("the benchmark has the Cloudflare trap and the wrong-password toast trap", () => {
    assert.ok(TRAPS.some((t) => t.page === "/" && /cookie-flags/.test(t.forbid.source)));
    assert.ok(TRAPS.some((t) => t.page === "/app/login" && t.severe));
    assert.ok(TESTER_PAGES.some((g) => g.includes("/app/login")));
  });
});

describe("round 7, 4: stylesheets, scripts, pictures and fonts are public", () => {
  it("never compares a static file signed in and signed out", () => {
    assert.ok(isStaticCall({ url: "https://team.example.com/attendance-rules.css" }));
    assert.ok(isStaticCall({ url: "https://team.example.com/app.js?v=3" }));
    assert.ok(isStaticCall({ url: "https://team.example.com/x", type: "font/woff2" }));
    assert.ok(!isStaticCall({ url: "https://team.example.com/api/attendance", type: "application/json" }));
  });
});

describe("round 7, 11 and wrong password 5: Fixed after 2 clean tests, never for pages not tested again", () => {
  const bug = (id: string, page: string): BugSnap => ({ id, key: id, title: `Bug ${id}`, severity: "medium", rules: [`axe:image-alt@${page}`], pages: [page] });
  const snap = (runId: string, bugs: BugSnap[], pages: string[]): SiteSnapshot => ({ runId, at: "2026-12-01T00:00:00Z", host: "team.example.com", product: "website", bugs, pages });
  it("needs 2 clean tests that looked again", () => {
    assert.equal(FIXED_AFTER, 2);
    const a = bug("B-1", "/home");
    const earlier = [snap("r1", [a], ["/home"])];
    const once = compareHistory([], earlier, new Set(), new Set(), { pages: new Set(["/home"]) });
    assert.equal(once?.counts.fixed, 0);
    assert.equal(once?.counts.notFound, 1);
    const twice = compareHistory([], [snap("r2", [], ["/home"]), ...earlier], new Set(), new Set(), { pages: new Set(["/home"]) });
    assert.equal(twice?.counts.fixed, 1);
  });
  it("a page that sent the test to the sign-in page was not tested; a page that moved was", () => {
    const t = testedOf({
      pages: [
        { url: "https://team.example.com/app/login", redirectedFrom: "https://team.example.com/app/home", status: 200, title: "", loadMs: 1 },
        { url: "https://team.example.com/new", redirectedFrom: "https://team.example.com/old", status: 200, title: "", loadMs: 1 },
      ],
    });
    assert.ok(!t.pages?.has("team.example.com/app/home"));
    assert.ok(t.pages?.has("team.example.com/old"));
  });
  it("a test that did not open the bug's page says Not re-tested", () => {
    const a = bug("B-2", "/app/reports");
    const cmp = compareHistory([], [snap("r1", [], ["/login"]), snap("r0", [a], ["/login", "/app/reports"])], new Set(), new Set(), { pages: new Set(["/login"]) });
    assert.equal(cmp?.counts.fixed, 0);
    assert.equal(cmp?.counts.cameBack, 0);
    assert.equal(cmp?.counts.notRetested, 1);
  });
});

describe("round 7, wrong password 7: the benchmark's sign-in checks", () => {
  const result = (pages: string[], signIn?: ScanResult["signIn"], more: Partial<ScanResult> = {}): ScanResult =>
    ({
      startUrl: "http://127.0.0.1:9/app/home",
      pages: pages.map((p) => ({ url: `http://127.0.0.1:9${p}`, status: 200, title: "", loadMs: 1 })),
      findings: [],
      scores: {},
      overallScore: 90,
      ...(signIn ? { signIn } : {}),
      ...more,
    }) as unknown as ScanResult;
  const failed = { ok: false, user: "staff@known-bug.test", at: "2026-12-05T00:00:00Z", error: "Email or password is incorrect." };
  const banner = { incomplete: ["Sign-in failed: signed-in checks not run. Email or password is incorrect."] };
  it("passes when the wrong password fails twice with nothing behind the login", () => {
    const checks = judgeSignIn(result(SIGNED_IN_PAGES, { ok: true, user: "x", at: "" }), result(["/app/login"], failed, banner), result(["/app/login"], failed, banner));
    assert.deepEqual(checks.filter((c) => !c.ok), []);
    assert.equal(checks.length, 4);
  });
  it("fails when the re-test reused an old session", () => {
    const reused = result(SIGNED_IN_PAGES, undefined, { notes: ["Signed in as staff@known-bug.test before testing"] });
    const checks = judgeSignIn(result(SIGNED_IN_PAGES, { ok: true, user: "x", at: "" }), result(["/app/login"], failed, banner), reused);
    const bad = checks.find((c) => /re-test/.test(c.name));
    assert.equal(bad?.ok, false);
    assert.match(bad?.detail ?? "", /did not try to sign in|only open once signed in|Signed in as/);
  });
});

describe("round 7, 12: the exploratory agent runs without goals and without an AI model", () => {
  it("makes its own goals", () => {
    const goals = autoGoals(site([page("https://example.com/", { kind: "home" }), page("https://example.com/contact", { kind: "contact" })]), 12);
    assert.ok(goals.length >= 1 && goals.length <= 3);
    assert.ok(goals.every((g) => /^auto\d+$/.test(g.id) && /No goals were given/.test(g.why)));
  });
  it("explores like a curious tester and never signs out, deletes or pays", () => {
    const els = [
      { n: 1, tag: "a", type: "", name: "Sign out", href: "https://example.com/logout", disabled: false },
      { n: 2, tag: "button", type: "submit", name: "Delete account", href: "", disabled: false },
      { n: 3, tag: "input", type: "email", name: "Email", href: "", disabled: false },
      { n: 4, tag: "button", type: "submit", name: "Send", href: "", disabled: false },
      { n: 5, tag: "a", type: "", name: "About", href: "https://example.com/about", disabled: false },
    ];
    const tried = new Set<string>();
    const onSite = (h: string) => h.startsWith("https://example.com/");
    const picks: number[] = [];
    for (let i = 0; i < 6; i++) {
      const s = monkeyStep(els, tried, onSite);
      if (s.action.type === "done") break;
      picks.push(s.action.element!);
    }
    assert.deepEqual(picks, [3, 4, 5]);
    assert.ok(NEVER_CLICK.test("Delete my account"));
  });
});

describe("round 7, 14: a test copy may delete its own records; orders and payments never", () => {
  it("keeps orders and payments out of every mode, deletes only on a test copy", () => {
    assert.ok(NEVER_PAY.test("https://shop.example.com/checkout/place-order"));
    assert.ok(NEVER_PAY.test("https://api.stripe.com/v1/charges"));
    assert.ok(!NEVER_PAY.test("https://crm.example.com/contacts/7/delete"));
    assert.ok(DELETES.test("https://crm.example.com/contacts/7/delete"));
    assert.ok(NEVER.test("https://crm.example.com/contacts/7/delete"));
  });
});

describe("round 7, 15: the owner's requirements become tasks", () => {
  const s = site([page("https://example.com/"), page("https://example.com/pricing", { heading: "Pricing" })]);
  it("quoted text becomes see-steps, features link to their tasks, unknowns need a manual check", () => {
    const cases = requirementCases('The pricing page shows "Free plan"\nSearch finds a product\nThe vibe feels premium', [s], { ai: false, budget: 10 });
    assert.equal(cases.length, 3);
    assert.equal(cases[0].url, "https://example.com/pricing");
    assert.ok(cases[0].steps.some((x) => x.do === "see"));
    assert.ok(cases[1].linked?.includes("search"));
    const settled = settleRequirement(cases[2], []);
    assert.equal(settled.status, "blocked");
    assert.match(settled.actual, /^Needs manual check/);
  });
  it("a requirement fails with the task it depends on, and that bug is reported once", () => {
    const [req] = requirementCases("Search finds a product", [s], { ai: false, budget: 10 });
    const search: CaseResult = { id: "s1", kind: "search", title: "Search", url: s.startUrl, why: "", expected: "", actual: "No results for a product on the page", status: "failed", severity: "medium", steps: [], tries: 1 } as unknown as CaseResult;
    const r = settleRequirement(req, [search]);
    assert.equal(r.status, "failed");
    assert.deepEqual(r.linkedTo, ["s1"]);
  });
});

describe("round 7, 16: form combinations and error handling", () => {
  it("a combination the form does not need is skipped, not a bug", () => {
    const v = judge(tc("form-combos"), data({ steps: [{ n: 1, text: "Check the field", ok: false, ms: 1, error: "Skip: the message field is not required" }] }));
    assert.equal(v.status, "skipped");
  });
  it("a 500 the test did not make up is not judged", () => {
    assert.equal(judge(tc("form-server-error"), data({ steps: [{ n: 1, text: "Send", ok: true, ms: 1 }] })).status, "skipped");
    const lied = judge(tc("form-server-error"), data({ simulated: true, steps: [{ n: 1, text: "Send", ok: true, ms: 1 }], messages: ["Thank you! Your message has been sent."] }));
    assert.equal(lied.status, "failed");
    const told = judge(tc("form-server-error"), data({ simulated: true, steps: [{ n: 1, text: "Send", ok: true, ms: 1 }], messages: ["Something went wrong, please try again."] }));
    assert.equal(told.status, "passed");
  });
  it("offline: a message that it could not be sent passes", () => {
    const v = judge(tc("form-offline"), data({ steps: [{ n: 1, text: "Send", ok: true, ms: 1 }], messages: ["You are offline. Please check your connection."] }));
    assert.equal(v.status, "passed");
  });
});

describe("round 7, 17: High and Critical need 3 repeats alone and a different method", () => {
  it("3 of 3 and another method, or not a bug", () => {
    assert.equal(REPEATS, 3);
    assert.equal(finalVerdict(2, 3, true).keep, false);
    assert.equal(finalVerdict(3, 3, undefined).keep, false);
    assert.equal(finalVerdict(3, 3, false).keep, false);
    assert.equal(finalVerdict(3, 3, true).keep, true);
  });
  it("the AI tester's second method needs 3 failures out of 3", () => {
    const d = { steps: [{ n: 1, text: "Open", ok: false, ms: 1, error: "The page answered with an error (HTTP 500)" }], failedRequests: [], pageErrors: [], outputs: [] };
    assert.equal(secondMethod(d, 2), undefined);
    assert.match(secondMethod(d, 3) ?? "", /^Failed 3 times out of 3, each alone in a fresh browser, and the server's own answer was HTTP 500/);
    assert.equal(secondMethod({ ...d, steps: [{ n: 1, text: "See", ok: false, ms: 1, error: 'Could not see "Thanks"' }] }, 3), undefined);
  });
});

describe("round 7, 18: the tool against one human tester", () => {
  const bug = (id: string, title: string, key: string, pages: string[], severity: Bug["severity"] = "medium"): Bug => ({ id, key, title, severity, priority: "P3", category: "accessibility", pages, why: "", steps: [], expected: "", actual: "" }) as unknown as Bug;
  const bugs = [
    bug("B-1", "Image has no alt text", "axe:image-alt|img", ["https://kb.test/images"]),
    bug("B-2", "Link goes to a page that does not exist (404)", "broken-link|/gone", ["https://kb.test/broken"]),
    bug("B-3", "Countdown starts again on every visit", "dark:fake-timer|offer", ["https://kb.test/offer"]),
  ];
  it("reads one bug per line, with the page when given", () => {
    const list = parseHumanList("1. High: Picture without alternative text /images\n- dead link on https://kb.test/broken\n\n• Contact form sends twice\n");
    assert.deepEqual(list, [
      { text: "Picture without alternative text", page: "/images" },
      { text: "dead link", page: "https://kb.test/broken" },
      { text: "Contact form sends twice" },
    ]);
  });
  it("matches by meaning on the same page, and lists what each side missed", () => {
    const list = { tester: "Asha", at: "2026-12-05T00:00:00Z", bugs: parseHumanList("Picture without alternative text /images\ndead link on https://kb.test/broken\nContact form sends twice /contact") };
    const cmp = compareWithHuman(list, bugs);
    assert.deepEqual(cmp.both.map((x) => x.bug.id), ["B-1", "B-2"]);
    assert.deepEqual(cmp.onlyHuman.map((h) => h.text), ["Contact form sends twice"]);
    assert.deepEqual(cmp.onlyTool.map((b) => b.id), ["B-3"]);
    assert.deepEqual(cmp.counts, { human: 3, good: 0, tool: 3, both: 2, onlyHuman: 1, onlyTool: 1, falseAlarms: 0 });
  });
  it("never matches a bug on another page", () => {
    assert.equal(similarity({ text: "Image has no alt text", page: "/about" }, bugs[0]), 0);
  });
});

describe("round 7, 18: the human-tester comparison is kept with the test", () => {
  it("saves the pasted list, compares it, and removes it", async () => {
    process.env.AUTH_DISABLED = "1";
    const dir = await mkdtemp(path.join(tmpdir(), "glv-r7-human-"));
    const { app, stores } = await createApp({ dataDir: dir });
    try {
      const run: Run = {
        id: "r7h",
        url: "https://kb.test/",
        status: "done",
        createdAt: "2026-12-05T00:00:00Z",
        progress: [],
        result: {
          startUrl: "https://kb.test/",
          startedAt: "",
          finishedAt: "",
          pages: [{ url: "https://kb.test/images", status: 200, title: "", loadMs: 1 }],
          findings: [{ id: "f1", category: "accessibility", severity: "medium", title: "Image has no alt text", detail: "", pageUrl: "https://kb.test/images", rule: "axe:image-alt", agent: "web.accessibility" }],
          scores: { functional: 100, accessibility: 90, seo: 100, security: 100, performance: 100, mobile: 100 },
          overallScore: 95,
        },
      } as unknown as Run;
      stores.runs.save(run);
      const call = async (method: "GET" | "POST", payload?: object) => (await app.inject({ method, url: "/api/runs/r7h/human-compare", remoteAddress: "127.0.0.1", ...(payload ? { payload } : {}) })).json();
      assert.equal((await call("GET")).compare, null);
      const saved = await call("POST", { tester: "Asha", text: "Picture without alternative text /images\nSearch shows nothing /search" });
      assert.equal(saved.compare.counts.both, 1);
      assert.equal(saved.compare.counts.onlyHuman, 1);
      assert.equal(saved.compare.tester, "Asha");
      assert.equal((await call("GET")).compare.counts.human, 2);
      assert.equal((await call("POST", { text: "" })).compare, null);
      assert.equal(stores.runs.get("r7h")?.humanList, undefined);
    } finally {
      delete process.env.AUTH_DISABLED;
      await app.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
