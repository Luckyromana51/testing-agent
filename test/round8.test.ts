import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PLANTED, TESTER_PAGES, TRAPS } from "../src/benchmark/index.js";
import { expectedFor, isRawTool, plainLines, plainText } from "../src/bugs.js";
import { isOwnBlock, onlyInfraCookies } from "../src/infra-noise.js";
import { manualOf } from "../src/manual-checks.js";
import { plainSummary } from "../src/priority.js";
import { cut } from "../src/report-html.js";
import { cspParts } from "../src/agents/web/signals.js";
import { pairwiseFormCases } from "../src/tester/features.js";
import { judge, toolTask } from "../src/tester/flows.js";
import { proofOf } from "../src/tester/proof.js";
import { caseEvidence, findingsFrom } from "../src/tester/report.js";
import type { RunData } from "../src/tester/runner.js";
import type { FileSet } from "../src/tester/testfiles.js";
import type { CaseResult, Component, PageInfo, TesterReport, TestCase } from "../src/tester/types.js";
import type { Finding } from "../src/types.js";

/*
 * Round 8 (Lucky, December 2026): the pure parts of the fixes. The browser parts (Merge PDF, Remove
 * pages, the shop, the CSP page) run on the known-bug site in test/known-bugs.test.ts.
 */

const data = (d: Partial<RunData> = {}): RunData => ({ steps: [], outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], stopped: [], tracking: [], messages: [], downloads: 0, finalUrl: "", finalText: "", ms: 0, ...d });
const tc = (kind: TestCase["kind"], extra: Partial<TestCase> = {}): TestCase => ({ id: "t1", kind, title: kind, why: "", url: "https://example.com/contact", steps: [], expected: "It works.", severity: "medium", by: "rules", ...extra });
const result = (extra: Partial<CaseResult> = {}): CaseResult => ({
  id: "c1",
  kind: "upload-convert",
  title: "Merge 3 PDFs",
  url: "https://example.com/merge",
  why: "The page merges PDFs.",
  expected: "One PDF with all 6 pages.",
  actual: "It has 4 pages, but 6 were expected.",
  status: "failed",
  severity: "medium",
  by: "rules",
  steps: [{ n: 1, text: "Upload 3 files", ok: true, ms: 10, screenshot: "s1.jpg" }],
  outputs: [],
  consoleErrors: [],
  failedRequests: [],
  tries: 3,
  failures: 3,
  confidence: "high",
  ms: 100,
  ...extra,
});
const set: FileSet = {
  good: [1, 2, 3].map((i) => ({ path: `/t/f${i}.pdf`, name: `f${i}.pdf`, colour: [i, i, i] as [number, number, number] })) as unknown as FileSet["good"],
  wrong: { path: "/t/w.txt", name: "w.txt" } as unknown as FileSet["wrong"],
  pages4: { path: "/t/four.pdf", name: "four.pdf" } as unknown as FileSet["pages4"],
  family: "pdf",
  format: "pdf",
};
const page = (url: string, heading: string): PageInfo => ({ url, title: heading, kind: "tool", purpose: "", components: [], heading, excerpt: "" });
const upload: Component = { kind: "file-upload", label: "Upload", selector: "#f", meta: { multiple: true } };

describe("round 8, 1-2: Merge PDF and Remove pages, the whole task", () => {
  it("merges 3 files and expects 6 pages in the order they were uploaded", () => {
    const t = toolTask(page("https://example.com/merge-pdf", "Merge PDF"), upload, set);
    assert.equal(t.tool, "merge");
    assert.equal(t.files.length, 3);
    assert.equal(t.expect.pages, 6);
    assert.equal(t.expect.pagesWhy, "3 files of 2 pages each");
  });
  it("removes page 2 of the 4-page file and expects pages 1, 3 and 4", () => {
    const t = toolTask(page("https://example.com/remove-pages", "Remove pages from PDF"), upload, set);
    assert.equal(t.tool, "pages");
    assert.deepEqual(t.files, ["/t/four.pdf"]);
    assert.equal(t.expect.pages, 3);
    assert.match(t.says, /page 2 removed/);
  });
  it("a button that stayed disabled is Could not test, never a failure", () => {
    const v = judge(tc("upload-convert"), data({ steps: [{ n: 1, text: "Press the tool's main button", ok: false, ms: 0, error: 'Could not test: the "Merge" button stayed disabled for 45 s after 3 file(s) were added' }] }));
    assert.equal(v.status, "blocked");
  });
});

describe("round 8, 3: no Passed with weak proof", () => {
  const report = (cases: CaseResult[]): TesterReport => ({ cases, reviews: [], site: { startUrl: "https://example.com/", purpose: "", pages: [], understoodBy: "rules" }, brain: "rules", notes: [], safeMode: true }) as unknown as TesterReport;
  it("some tasks done and some not is Partial, not Passed", () => {
    const { types } = proofOf(report([result({ status: "passed" }), result({ id: "c2", status: "blocked", actual: "Could not test: no file came back" })]));
    const conv = types.find((t) => t.type === "File conversion output checks");
    assert.equal(conv?.status, "partial");
  });
  it("an exploratory goal with no real steps is not Passed", () => {
    const { types } = proofOf(report([result({ kind: "ai-goal", status: "blocked", actual: "Needs manual check: the exploratory agent took only 0 real steps" })]));
    assert.notEqual(types.find((t) => t.type === "AI exploratory agent")?.status, "passes");
  });
  it("sorts the tasks into positive, negative, smoke, race, shop and pairwise rows", () => {
    const { types } = proofOf(
      report([
        result({ status: "passed" }),
        result({ id: "w1", kind: "upload-wrong-type", status: "passed" }),
        // Round 9: Race conditions counts only when the button was really pressed twice.
        result({ id: "double-tool", kind: "double-submit", status: "passed", pressedTwice: true }),
        result({ id: "cart", kind: "cart-coupon", status: "failed" }),
        // Round 9: a real pairwise task has two wrong fields, one of them a wrong value typed in.
        result({ id: "pair1", kind: "form-combos", status: "passed", title: 'Contact form on /: combination 1 (name empty, email "name@", message filled in)' }),
      ]),
    );
    const of = (n: string) => types.find((t) => t.type === n)?.status;
    assert.equal(of("Positive testing"), "passes");
    assert.equal(of("Negative testing"), "fails");
    assert.equal(of("Smoke testing"), "passes");
    assert.equal(of("Race conditions"), "passes");
    assert.equal(of("Business logic (stores)"), "fails");
    assert.equal(of("Pairwise / combinatorial for forms"), "passes");
    assert.equal(of("Error handling (pages and tools)"), undefined, "no error task ran: no row, its other checks decide");
  });
});

describe("round 8, 4: the CSP card", () => {
  const msg = `Refused to execute inline script because it violates the following Content Security Policy directive: "script-src 'self'". Either the 'unsafe-inline' keyword, a hash ('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='), or a nonce ('nonce-...') is required to enable inline execution.`;
  it("reads the rule, the place and the hash from Chrome's message", () => {
    const p = cspParts({ text: msg, source: "https://example.com/", line: 276, column: 9 }, "https://example.com/");
    assert.equal(p.directive, "script-src 'self'");
    assert.equal(p.hash, "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=");
    assert.match(p.where, /\(index\):276/);
  });
  it("keeps the exact console message and the hash on the card", () => {
    const lines = plainLines(`1. Console message: ${msg}\nHash the browser asks for: 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='`, 4);
    assert.equal(lines.length, 2);
    assert.ok(lines[0].includes("sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="), lines[0]);
    assert.ok(lines[1].includes("'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='"), lines[1]);
    assert.ok(!isRawTool(lines[1]));
  });
  it("still hides a hash that is not part of a CSP message", () => {
    assert.equal(plainText("Integrity sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU= on a script"), "Integrity (a script hash) on a script");
  });
});

describe("round 8, 5: evidence on every failed or blocked task", () => {
  it("says what the page said, the console and the network, also when there was nothing", () => {
    const ev = caseEvidence(result({ messages: ["The conversion failed. Please try again."], consoleErrors: [], failedRequests: ["500 POST https://example.com/api/merge"], har: "x.har" }));
    assert.match(ev[0], /^What the page said: "The conversion failed/);
    assert.match(ev[1], /^Browser console during this task: no errors/);
    assert.match(ev[2], /^Network: 1 call failed: 500 POST/);
  });
  it("a blocked task gets the same evidence, its picture and its network log in the manual section", () => {
    const fs = findingsFrom({ cases: [result({ status: "blocked", actual: "Could not test: no file came back", steps: [{ n: 1, text: "Press Merge", ok: false, ms: 0, error: "No file came back", screenshot: "bad.jpg" }], har: "x.har" })], reviews: [] } as unknown as TesterReport);
    assert.equal(fs.length, 1);
    assert.ok(fs[0].manual);
    assert.equal(fs[0].screenshot, "bad.jpg");
    assert.ok(fs[0].files?.some((f) => f.file === "x.har"));
    const m = manualOf(fs[0]);
    assert.ok(m.evidence?.some((l) => /^What the page said/.test(l)));
    assert.ok(m.evidence?.some((l) => /^Network: no failed calls/.test(l)));
  });
});

describe("round 8, 6: Cloudflare noise and our own blocks", () => {
  it("drops a cookie finding that names only __cf_bm", () => {
    assert.ok(onlyInfraCookies({ rule: "zap:10054", title: "Cookie without SameSite Attribute", evidence: "Set-Cookie: __cf_bm=abc" }));
    assert.ok(!onlyInfraCookies({ rule: "zap:10054", title: "Cookie without SameSite Attribute", evidence: "Set-Cookie: __cf_bm=abc\nSet-Cookie: session=1" }));
  });
  it("knows the test's own blocked requests", () => {
    assert.ok(isOwnBlock("Failed to load resource: net::ERR_BLOCKED_BY_CLIENT"));
    assert.ok(!isOwnBlock("Failed to load resource: the server responded with a status of 404"));
  });
});

describe("round 8, 9: broken text", () => {
  it("cuts a long line at a sentence end, not at a dot inside a word", () => {
    const s = 'Add the hash to your policy (see developer.mozilla.org"). Then reload the page and check the console again for any other blocked script.';
    assert.equal(cut(s, 70), 'Add the hash to your policy (see developer.mozilla.org").');
    // Round 9 (Lucky: no "…" cut-offs): at least the first whole sentence, never cut mid-sentence.
    const short = cut(s, 30);
    assert.equal(short, 'Add the hash to your policy (see developer.mozilla.org").');
    assert.ok(!/^org/.test(cut("See developer.mozilla.org for more. Then reload.", 20)));
  });
  it("turns a title into a sensible Expected line", () => {
    assert.equal(expectedFor("x", "x", "2 requests failed to load"), "All requests load.");
    assert.ok(!/not not|were not not/i.test(expectedFor("x", "x", "Issues were not logged")));
  });
  it("says \"1 high bug needs fixing first\"", () => {
    const f = { rule: "x", title: "A", severity: "high", category: "functional", pageUrl: "https://e.com/", detail: "" } as unknown as Finding;
    const s = plainSummary({ findings: [f], pages: [{ url: "https://e.com/" }] as never, overallScore: 50, incomplete: [] });
    assert.match(s, /1 high bug needs fixing first: it breaks/);
  });
});

describe("round 8, 10: more coverage", () => {
  it("pairwise combinations of the contact form put two wrong fields together", () => {
    const cs = pairwiseFormCases("https://example.com/contact", "/contact", undefined, "a@example.com");
    // Round 10: real pairwise over every value a visitor gets wrong (empty, too short, a broken email), at most 6.
    assert.ok(cs.length >= 2 && cs.length <= 6, String(cs.length));
    for (const c of cs) {
      assert.equal(c.kind, "form-combos");
      assert.match(c.title, /combination \d/);
      assert.equal(c.steps.at(-2)?.do, "click");
    }
  });
  it("a form sent twice by a double-click is a bug; sent once is a pass", () => {
    const form = tc("double-submit", { id: "double-send", testMode: true });
    assert.equal(judge(form, data({ sends: ["POST https://example.com/api/enquiry", "POST https://example.com/api/enquiry"] })).status, "failed");
    assert.equal(judge(form, data({ sends: ["POST https://example.com/api/enquiry"] })).status, "passed");
    assert.equal(judge(form, data({ sends: [] })).status, "blocked");
  });
  it("a tool pressed twice must still give a correct file", () => {
    const tool = tc("double-submit", { id: "double-tool" });
    assert.equal(judge(tool, data({ outputs: [{ name: "o.pdf", type: "pdf", file: "o.pdf", checks: [{ ok: true, text: "6 pages, as expected" }] }] as never })).status, "passed");
    assert.equal(judge(tool, data({ outputs: [{ name: "o.pdf", type: "pdf", file: "o.pdf", checks: [{ ok: false, text: "It has 12 pages, but 6 were expected" }] }] as never })).status, "failed");
  });
  it("a shop that takes a made-up coupon fails; one that refuses it passes", () => {
    assert.equal(judge(tc("cart-coupon"), data({ messages: ["Coupon applied: 10% off your order."] })).status, "failed");
    assert.equal(judge(tc("cart-coupon"), data({ messages: ['Coupon "GLV-NOT-A-REAL-CODE" does not exist!'] })).status, "passed");
    assert.equal(judge(tc("cart-coupon"), data({ steps: [{ n: 1, text: "coupon", ok: false, ms: 0, error: "Skip: the cart has no coupon box" }] })).status, "skipped");
  });
  it("a cart that goes negative fails; one that refuses -1 passes", () => {
    assert.equal(judge(tc("cart-quantity"), data({ cart: { value: "-1", valid: true, negative: "Subtotal: -₹1,200" } })).status, "failed");
    assert.equal(judge(tc("cart-quantity"), data({ cart: { value: "1", valid: true, negative: null }, messages: ["Quantity must be at least 1."] })).status, "passed");
    assert.equal(judge(tc("cart-quantity"), data({ cart: { value: "-1", valid: false, negative: null } })).status, "passed");
  });
});

describe("round 8: the known-bug site", () => {
  it("has the tools and the shop, with a planted bug and known-good pages", () => {
    assert.ok(TESTER_PAGES.some((g) => g.includes("/tools/merge-pdf") && g.includes("/tools/remove-pages") && g.includes("/tools/broken-merge")));
    assert.ok(TESTER_PAGES.some((g) => g.includes("/shop/widget")));
    assert.ok(PLANTED.some((p) => p.page === "/tools/broken-merge"));
    assert.ok(PLANTED.some((p) => p.page === "/shop/widget" && p.expect.test("ai-tester:cart-coupon")));
    assert.ok(PLANTED.some((p) => p.page === "/csp-inline"));
    for (const p of ["/tools/merge-pdf", "/tools/remove-pages", "/shop/widget"]) assert.ok(TRAPS.some((t) => t.page === p && t.severe), p);
  });
});
