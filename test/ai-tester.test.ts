import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { chromium, type Browser } from "playwright";
import type { z } from "zod";
import { analyticsSeen, secretsInJs } from "../src/agents/web/human-checks.js";
import { groupFindings } from "../src/group.js";
import { HANDBOOK } from "../src/handbook.js";
import { plainSummary, priorityOf, topFixes } from "../src/priority.js";
import { scanSite } from "../src/runner/scan.js";
import { classify } from "../src/tester/discover.js";
import { judge, toolExpectation } from "../src/tester/flows.js";
import { runAiTester } from "../src/tester/index.js";
import type { Brain } from "../src/tester/llm.js";
import { checkOutput, imageSize, pdfPageCount, sniff } from "../src/tester/outputs.js";
import type { RunData } from "../src/tester/runner.js";
import { familyOf, makeFileSet, makePdf, makePng, TEST_COLOURS } from "../src/tester/testfiles.js";
import type { PageInfo, TestCase } from "../src/tester/types.js";
import { toolById } from "../src/tools/index.js";
import type { Finding, ScanResult } from "../src/types.js";
import { startConverterSite, type ConverterSite } from "./fixtures/converter-site.js";

process.env.DEFAULT_TOOLS = "none";
process.env.ALLOW_PRIVATE_TARGETS = "1";

const RULES: Brain = { kind: "rules", vision: false, label: "rules", ask: async () => Promise.reject(new Error("no model")) };
const hasPoppler = (() => {
  try {
    execFileSync("pdftoppm", ["-v"], { stdio: "ignore" });
    return true;
  } catch (e) {
    return (e as { status?: number }).status === 99;
  }
})();

describe("AI tester: test files and output checks", () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "glv-ait-"));
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it("makes real PNG pictures and PDFs, and reads them back", () => {
    const png = makePng(40, 30, [10, 20, 30]);
    assert.equal(sniff(png), "png");
    assert.deepEqual(imageSize(png), { w: 40, h: 30 });
    const pdf = makePdf([TEST_COLOURS[0], TEST_COLOURS[1], TEST_COLOURS[2]]);
    assert.equal(sniff(pdf), "pdf");
    assert.equal(pdfPageCount(pdf), 3);
    assert.equal(sniff(Buffer.from("<!doctype html><html>error</html>")), "html");
  });

  it("picks files that fit the upload's accept list", async () => {
    assert.equal(familyOf("image/png,image/jpeg").family, "image");
    assert.equal(familyOf("application/pdf").family, "pdf");
    assert.equal(familyOf(".docx").family, "docx");
    assert.equal(familyOf("", "Upload your photos").family, "image");
    const set = await makeFileSet(dir, "image/*", 3);
    assert.equal(set.good.length, 3);
    assert.ok(set.good.every((f) => f.colour));
    assert.match(set.wrong.name, /\.png$/);
  });

  it("says an error page saved as .pdf is not a PDF", async () => {
    const f = path.join(dir, "fake.pdf");
    await writeFile(f, "<!doctype html><html><body>500 Internal Server Error</body></html>");
    const out = await checkOutput(f, { type: "pdf" }, dir, "fake");
    assert.ok(out.checks.some((c) => !c.ok && /web page/.test(c.text)));
  });

  it("checks page count, blank pages and order", { skip: !hasPoppler && "Poppler not installed" }, async () => {
    const f = path.join(dir, "out.pdf");
    await writeFile(f, makePdf([TEST_COLOURS[1], TEST_COLOURS[0]]));
    const out = await checkOutput(f, { type: "pdf", pages: 3, pageColours: TEST_COLOURS.slice(0, 3), noBlankPages: true }, dir, "o");
    const bad = out.checks.filter((c) => !c.ok).map((c) => c.text);
    assert.ok(bad.some((t) => /It has 2 pages, but 3 were expected/.test(t)), bad.join("; "));
    assert.ok(bad.some((t) => /do not follow the order/.test(t)), bad.join("; "));
    assert.ok(out.previews?.length);
  });
});

describe("AI tester: planning and judging", () => {
  const page = (over: Partial<PageInfo>): PageInfo => ({ url: "https://x.test/", title: "", kind: "tool", purpose: "", components: [], heading: "", excerpt: "", ...over });

  it("classifies pages like a tester", () => {
    assert.equal(classify("https://x.test/login", "Sign in", [], false), "login");
    assert.equal(classify("https://x.test/jpg-to-pdf", "JPG to PDF", [{ kind: "file-upload", label: "Upload" }], false), "tool");
    assert.equal(classify("https://x.test/", "Home", [], true), "home");
    assert.equal(classify("https://x.test/privacy-policy", "Privacy", [], false), "policy");
  });

  it("expects one page per picture, in order, from an image-to-PDF tool", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "glv-ait-"));
    const set = await makeFileSet(dir, "image/png", 3);
    const { expect } = toolExpectation(page({ heading: "Convert JPG to PDF" }), set, 3);
    assert.equal(expect.type, "pdf");
    assert.equal(expect.pages, 3);
    assert.equal(expect.pageColours?.length, 3);
    const compress = toolExpectation(page({ heading: "Compress PDF" }), await makeFileSet(dir, "application/pdf", 1), 1);
    assert.ok(compress.expect.smallerThan);
    await rm(dir, { recursive: true, force: true });
  });

  const data = (over: Partial<RunData>): RunData => ({ steps: [], outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], stopped: [], tracking: [], messages: [], downloads: 0, finalUrl: "", finalText: "", ms: 0, ...over });
  const tc = (kind: TestCase["kind"]): TestCase => ({ id: "t1", kind, title: kind, why: "", url: "https://x.test/", steps: [], expected: "", severity: "high", by: "rules" });

  it("judges like a tester reads the screen", () => {
    assert.equal(judge(tc("upload-wrong-type"), data({ messages: ["Only JPG and PNG images are supported."] })).status, "passed");
    assert.equal(judge(tc("upload-wrong-type"), data({ pageErrors: ["convert failed 500"] })).status, "failed");
    assert.equal(judge(tc("upload-wrong-type"), data({})).severity, "low");
    assert.equal(judge(tc("login-wrong-password"), data({ messages: ["Incorrect email or password"] })).status, "passed");
    assert.equal(judge(tc("login-wrong-password"), data({ failedRequests: ["500 POST https://x.test/login"] })).status, "failed");
    // Round 12 (Lucky 12): a form that sent with a field empty or wrong, stopped by test mode, already
    // shows nothing checked the value before sending: Low, "the server may still refuse it".
    const sent = judge(tc("contact-validation"), data({ stopped: ["POST x.test/contact — not sent"] }));
    assert.equal(sent.status, "failed");
    assert.equal(sent.severity, "low");
    assert.match(sent.actual, /^No check before sending/);
    assert.match(sent.actual, /no message appeared before sending\. The site's server may still refuse it/);
    assert.equal(judge(tc("contact-submit"), data({ finalText: "Thank you! We will be in touch." })).status, "passed");
    assert.equal(judge(tc("search-nothing"), data({ finalText: "No results found for zzqxglvnothing" })).status, "passed");
    assert.equal(
      judge(tc("upload-convert"), data({ outputs: [{ file: "a.pdf", name: "a.pdf", bytes: 10, type: "pdf", checks: [{ ok: false, text: "Page 2 is blank" }] }] })).status,
      "failed",
    );
  });
});

describe("AI tester: end to end on an image-to-PDF converter", () => {
  let browser: Browser;
  let good: ConverterSite;
  let buggy: ConverterSite;
  let dir: string;
  let goodRun: Awaited<ReturnType<typeof runAiTester>>;
  let badRun: Awaited<ReturnType<typeof runAiTester>>;
  before(async () => {
    browser = await chromium.launch();
    dir = await mkdtemp(path.join(tmpdir(), "glv-ait-e2e-"));
    good = await startConverterSite("good");
    buggy = await startConverterSite("buggy");
    const opts = { brain: RULES, log: () => {}, maxPages: 6, review: false, retries: 1, browser };
    goodRun = await runAiTester({ ...opts, startUrl: good.url, artifactsDir: path.join(dir, "good"), workDir: path.join(dir, "gw") });
    badRun = await runAiTester({ ...opts, startUrl: buggy.url, artifactsDir: path.join(dir, "bad"), workDir: path.join(dir, "bw") });
  });
  after(async () => {
    await browser.close();
    await good.close();
    await buggy.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("explores the site and understands it is a converter", () => {
    assert.ok(goodRun.report.site.pages.some((p) => p.kind === "tool"));
    assert.ok(goodRun.report.site.pages.some((p) => p.components.some((c) => c.kind === "file-upload")));
  });

  it("uploads 3 pictures, converts, downloads the PDF and checks it", () => {
    const c = goodRun.report.cases.find((x) => x.kind === "upload-convert");
    assert.ok(c, "an upload case was planned");
    assert.equal(c.status, "passed", c.actual);
    assert.equal(c.outputs[0]?.type, "pdf");
    assert.equal(c.outputs[0]?.pages, 3);
    assert.ok(c.steps.every((s) => s.screenshot), "a screenshot after every step");
    assert.ok(c.har);
    if (hasPoppler) assert.ok(c.outputs[0].checks.some((k) => k.ok && /follow the order/.test(k.text)));
  });

  it("passes the polite-refusal cases on the good site", () => {
    for (const kind of ["upload-wrong-type", "upload-nothing", "contact-validation"] as const) {
      const c = goodRun.report.cases.find((x) => x.kind === kind);
      assert.equal(c?.status, "passed", `${kind}: ${c?.actual}`);
    }
    // No bug on the good site; anything the test could not settle is "Needs manual check", not a bug.
    const bugs = goodRun.findings.filter((f) => f.rule.startsWith("ai-tester:") && !f.manual);
    assert.equal(bugs.length, 0, bugs.map((f) => `${f.title}: ${f.actual}`).join("; "));
    // Round 9: a classic form's slow-server, retry and refresh tests are not guesses.
    for (const kind of ["form-timeout", "retry-after-error", "refresh-after-submit"] as const) {
      const c = goodRun.report.cases.find((x) => x.kind === kind && /^Contact form/.test(x.title));
      assert.ok(c && c.status !== "failed", `${kind}: ${c?.status} ${c?.actual}`);
    }
  });

  it("catches the broken converter: missing page and wrong order, re-run before reporting", () => {
    const c = badRun.report.cases.find((x) => x.kind === "upload-convert");
    assert.equal(c?.status, "failed");
    assert.match(c?.actual ?? "", /It has 2 pages, but 3 were expected/);
    if (hasPoppler) assert.match(c?.actual ?? "", /do not follow the order/);
    assert.equal(c?.tries, 2);
    assert.equal(c?.failures, 2);
    const f = badRun.findings.find((x) => x.rule === "ai-tester:upload-convert");
    assert.ok(f);
    assert.equal(f.severity, "critical");
    assert.ok(f.steps?.length && f.expected && f.actual && f.screenshot);
    assert.ok(f.files?.some((x) => /Output file/.test(x.label)));
    assert.ok(f.reproduced && f.reproduced.failed === 2);
  });

  it("catches the crash on a wrong file, and flags the form that sends empty for a person", () => {
    assert.equal(badRun.report.cases.find((x) => x.kind === "upload-wrong-type")?.status, "failed");
    // Round 12 (Lucky 12): test mode stopped the send, which already shows nothing checked the empty
    // field first: Low, and safe mode stopping the request does not turn it into "Could not test".
    const empty = badRun.report.cases.find((x) => x.kind === "contact-validation");
    assert.equal(empty?.status, "failed", empty?.actual);
    assert.equal(empty?.severity, "low");
    assert.match(empty?.actual ?? "", /^No check before sending/);
  });

  it("round 11: awkward files, promises and keyboard only, with no false alarm on the good site", () => {
    const goodEdge = goodRun.report.cases.filter((x) => x.kind === "upload-edge");
    assert.ok(goodEdge.length >= 5, `awkward-file tasks: ${goodEdge.length}`);
    for (const c of goodEdge) assert.equal(c.status, "passed", `${c.title}: ${c.actual}`);
    // A Hindi or Chinese file name really reaches the page (the test browser drops such a path).
    assert.match(goodRun.report.cases.find((x) => /Hindi/.test(x.title))?.actual ?? "", /the tool handled it/);
    assert.equal(goodRun.report.cases.find((x) => x.kind === "tool-keyboard")?.status, "passed");
    const claim = goodRun.report.cases.find((x) => x.kind === "tool-claim");
    assert.equal(claim?.status, "passed", claim?.actual);
    assert.match(claim?.actual ?? "", /^"Free, no sign-up": the task ran to the end/);
    // Firefox and WebKit: run on the server image; where they are missing, "Could not test", never a bug.
    for (const c of goodRun.report.cases.filter((x) => x.kind === "tool-browser")) assert.notEqual(c.status, "failed", c.actual);
    // The buggy site crashes on a damaged file and hides its picker from the keyboard.
    const damaged = badRun.report.cases.find((x) => x.kind === "upload-edge" && /damaged/.test(x.title));
    assert.equal(damaged?.status, "failed");
    assert.match(damaged?.actual ?? "", /JavaScript error/);
    const kb = badRun.report.cases.find((x) => x.kind === "tool-keyboard");
    assert.equal(kb?.status, "failed");
    assert.match(kb?.actual ?? "", /file picker cannot be reached/);
  });

  it("safe mode never sends an enquiry", () => {
    assert.ok(!buggy.requests.some((r) => r.method === "POST" && r.path === "/contact"));
    assert.ok(!good.requests.some((r) => r.method === "POST" && r.path === "/contact"));
    // Round 4: the contact form is filled in and sent in test mode; the request is stopped in the browser.
    // Round 10 (Lucky, rule 13): that is "blocked by test mode", not Passed and not a bug.
    const submit = goodRun.report.cases.find((x) => x.kind === "contact-submit");
    assert.equal(submit?.status, "skipped", submit?.actual);
    assert.match(submit?.actual ?? "", /^Blocked by test mode: the form took every field/);
  });

  it("an exploratory goal, driven by a model, replays the steps it took", async () => {
    // A scripted "model": upload several pictures, press Convert, save the file, done.
    let turn = 0;
    const scripted: Brain = {
      kind: "claude",
      vision: false,
      label: "scripted",
      async ask<T extends z.ZodType>(_schema: T, prompt: string): Promise<z.infer<T>> {
        // Only the goal loop is scripted: other questions (what the site is for) fall back to rules.
        if (!prompt.startsWith("Goal:")) throw new Error("not scripted");
        turn++;
        const num = (name: RegExp) => Number(new RegExp(`(\\d+): [a-z]+[^\\n]*${name.source}`, "i").exec(prompt)?.[1] ?? -1);
        const steps = [
          { thought: "Upload three pictures", action: { type: "upload", element: null, value: null, files: "several" }, bug: null, verdict: "continue" },
          { thought: "Convert", action: { type: "click", element: num(/"Convert to PDF"/), value: null, files: null }, bug: null, verdict: "continue" },
          { thought: "Save the PDF", action: { type: "download", element: num(/"Download PDF"/), value: null, files: null }, bug: null, verdict: "continue" },
          { thought: "Worked", action: { type: "done", element: null, value: null, files: null }, bug: null, verdict: "passed" },
        ];
        return steps[Math.min(turn - 1, steps.length - 1)] as z.infer<T>;
      },
    };
    const r = await runAiTester({ startUrl: good.url, brain: scripted, browser, log: () => {}, maxPages: 2, review: false, aiPlan: false, goals: "Convert three pictures to one PDF", artifactsDir: path.join(dir, "goal"), workDir: path.join(dir, "goalw") });
    const c = r.report.cases.find((x) => x.kind === "ai-goal");
    assert.ok(c);
    assert.equal(c.status, "passed", c.actual);
    assert.equal(c.outputs[0]?.pages, 3);
    assert.ok(c.steps.some((s) => s.thought));
  });
});

describe("report: top fixes first", () => {
  const f = (over: Partial<Finding>): Finding => ({ id: Math.random().toString(36), category: "functional", severity: "low", title: "t", detail: "Something is wrong here and it matters.", pageUrl: "https://x.test/", rule: "r", ...over });
  it("puts a broken main task above many small issues", () => {
    const findings = [
      ...Array.from({ length: 30 }, (_, i) => f({ rule: "alt", title: "Image has no alt text", pageUrl: `https://x.test/${i}` })),
      f({ rule: "ai-tester:upload-convert", severity: "critical", title: "Upload and convert: failed", confidence: "high" }),
      f({ rule: "ux:ai-review", severity: "medium", title: "Looks cluttered", confidence: "low" }),
    ];
    const top = topFixes(groupFindings(findings));
    assert.equal(top[0].group.first.rule, "ai-tester:upload-convert");
    assert.equal(top[0].priority, "P1");
    assert.equal(priorityOf({ severity: "low", pages: ["a"], first: f({}) }), "P4");
    const s = plainSummary({ findings, pages: [{ url: "https://x.test/", status: 200, title: "", loadMs: 1 }], overallScore: 70 } as unknown as ScanResult);
    assert.match(s, /1 critical/);
    assert.match(s, /AI tester/);
  });
});

describe("new human-like website checks", () => {
  it("reads analytics events and Consent Mode from requests", () => {
    const s = analyticsSeen([
      "https://www.googletagmanager.com/gtag/js?id=G-ABC123",
      "https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123&en=page_view&gcs=G111",
      "https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123&en=page_view",
      "https://connect.facebook.net/en_US/fbevents.js",
    ]);
    assert.deepEqual(s.loaded.sort(), ["GA4 tag G-ABC123", "Meta Pixel"]);
    assert.equal(s.pageViews, 2);
    assert.equal(s.consentMode, true);
    assert.ok(!s.events.some((e) => e.startsWith("Meta")));
  });

  it("finds secret keys in JavaScript but not public ones", () => {
    assert.equal(secretsInJs('var k="sk_live_' + "a".repeat(24) + '"').length, 1);
    assert.equal(secretsInJs('var maps="AIzaSyA' + "b".repeat(32) + '"').length, 0);
  });

  it("are in the testing handbook and the AI tester is a tool", () => {
    assert.ok(toolById("ai-tester"));
    for (const name of ["AI task testing (human-like tester)", "File conversion output checks", "Analytics and conversion tracking", "Dark mode"]) assert.ok(HANDBOOK.some((h) => h.name === name), name);
  });

  let server: Server;
  let result: ScanResult;
  let dir: string;
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "glv-human-"));
    server = createServer((req, res) => {
      if (req.method === "TRACE") {
        res.writeHead(200, { "content-type": "message/http" });
        return res.end(`TRACE / HTTP/1.1\r\nx-glv-trace: ${req.headers["x-glv-trace"]}\r\n`);
      }
      if (req.url === "/app.js") {
        res.writeHead(200, { "content-type": "application/javascript" });
        return res.end(`var stripe = "sk_live_${"a".repeat(24)}";`);
      }
      if (req.url === "/clip.mp4") {
        res.writeHead(404);
        return res.end();
      }
      if (req.url?.startsWith("/glv-test-")) {
        res.writeHead(400, { "content-type": "text/html" });
        return res.end("<h1>Bad Request</h1><p>Werkzeug Debugger: Traceback (most recent call last): File /var/www/app.py</p>");
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title><script src="/app.js"></script></head><body><h1>Shop</h1>
<form method="post" action="/signup"><h2>Create account</h2><input type="text" name="email" aria-label="Email"><input type="text" name="phone" aria-label="Phone"><input type="password" name="password"><button>Sign up</button></form>
<video src="/clip.mp4" width="320" height="180"></video></body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    result = await scanSite({ url, maxPages: 1, product: "website", agents: ["func.form-formats", "sec.form-csrf", "sec.http-methods", "sec.js-secrets", "sec.password-policy", "func.error-page", "func.media-plays"], artifactsDir: dir, writes: { allowed: true, testCopy: true, why: "The project is marked as a test copy" }, parallel: 1, checkLinks: false });
  });
  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("find the planted problems", () => {
    const rules = new Set(result.findings.map((x) => x.rule));
    for (const r of ["form:accepts-bad-format", "sec:form-no-csrf", "sec:trace-enabled", "sec:secret-in-js", "sec:weak-password-rule", "error-page:raw-server-page", "media:does-not-play"]) assert.ok(rules.has(r), `${r} missing; got ${[...rules].join(", ")}`);
  });
});
