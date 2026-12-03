import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import type { Finding } from "../types.js";
import { explore } from "./discover.js";
import { exploreGoal } from "./explorer.js";
import { fileKey, judge, planCases } from "./flows.js";
import type { Brain } from "./llm.js";
import { aiCases, goalCases } from "./planner.js";
import { findingsFrom } from "./report.js";
import { pagesToReview, reviewPages } from "./review.js";
import { runCase, type RunData } from "./runner.js";
import type { WriteMode } from "./safety.js";
import { makeFileSet, type FileSet } from "./testfiles.js";
import type { CaseKind, CaseResult, TestCase, TesterReport } from "./types.js";

/*
 * The AI tester, end to end: Explore → Plan → Act → Verify → Report.
 * Each failed case is done again (up to 3 times in all) before it is reported, so a one-off
 * hiccup is not called a bug; the report says how sure it is.
 */

export interface TesterOptions {
  startUrl: string;
  /** Pages the scanner already found. */
  urls?: string[];
  brain: Brain;
  artifactsDir: string;
  workDir: string;
  log: (m: string) => void;
  signal?: AbortSignal;
  maxPages?: number;
  /** Steps the exploratory tester may take per goal. */
  budget?: number;
  /** Goals for the exploratory tester, one per line ("try to break the sign-up form"). */
  goals?: string;
  /** Contact, sign-up and newsletter forms may really be sent (a test site or the client's own). */
  sendForms?: boolean;
  /** Let the AI add its own cases (with a model). */
  aiPlan?: boolean;
  /** Review pages like a first-time visitor. */
  review?: boolean;
  /** Pages to review. */
  reviewPages?: number;
  login?: { loginUrl?: string; username?: string; password?: string; successText?: string };
  product?: string;
  /** The last AI test of the same project, to say what changed. */
  previous?: TesterReport;
  browser?: Browser;
  /** Re-runs of a failed case (2 means up to 3 tries in all). */
  retries?: number;
  /** The owner's test email address for forms (round 6: spam filters block made-up addresses). */
  testEmail?: string;
}

const MODE: Partial<Record<CaseKind, WriteMode>> = {
  "upload-convert": "uploads",
  "upload-wrong-type": "uploads",
  "upload-nothing": "uploads",
  "upload-several": "uploads",
  login: "forms",
  "login-wrong-password": "forms",
  logout: "forms",
  "contact-submit": "forms",
  "contact-spam": "forms",
  search: "forms",
  "search-nothing": "forms",
  "filters-sort": "forms",
  pagination: "forms",
  "cart-checkout": "forms",
  "cookie-banner": "forms",
  "chat-widget": "forms",
  modal: "forms",
  // Validation cases read only: if a form sends bad details with no warning, that is the finding.
  "signup-validation": "none",
  "contact-validation": "none",
  "forgot-password": "none",
  newsletter: "none",
};

/**
 * How a second, different method confirmed a failure (round 6: a High or Critical needs one): the
 * case failed again in a fresh browser, and the network log, the browser's error log, the page's
 * own title or the file's bytes show the same problem. A failure read only from the screen's text
 * has no second method, and goes to "Needs manual check".
 */
export function secondMethod(d: Pick<RunData, "steps" | "failedRequests" | "pageErrors" | "outputs">, failures: number): string | undefined {
  if (failures < 2) return undefined;
  const bad = d.steps.find((s) => !s.ok)?.error ?? "";
  const http = /answered with an error \(HTTP (\d+)\)/.exec(bad);
  if (http) return `Failed again in a fresh browser, and the server's own answer was HTTP ${http[1]}`;
  if (/shows a "page not found" screen/.test(bad)) return "Failed again in a fresh browser, and the page's own title or heading says it was not found";
  const five = d.failedRequests.find((r) => /^5\d\d/.test(r));
  if (five) return `Failed again in a fresh browser, and the network log shows the server error (${five.split(" ")[0]})`;
  if (d.pageErrors.length) return "Failed again in a fresh browser, and the browser's own error log shows the error";
  if (d.outputs.some((o) => o.checks.some((c) => !c.ok))) return "Failed again in a fresh browser, and the file's own bytes show the problem";
  return undefined;
}

function toResult(tc: TestCase, d: RunData, verdict: ReturnType<typeof judge>, tries: number, failures: number): CaseResult {
  return {
    id: tc.id,
    kind: tc.kind,
    title: tc.title,
    url: tc.url,
    why: tc.why,
    expected: tc.expected,
    actual: verdict.actual,
    status: verdict.status,
    severity: verdict.severity ?? tc.severity,
    by: tc.by,
    steps: d.steps,
    outputs: d.outputs,
    consoleErrors: [...d.pageErrors, ...d.consoleErrors].slice(0, 20),
    failedRequests: d.failedRequests.slice(0, 20),
    ...(d.har ? { har: d.har } : {}),
    ...(d.tree ? { tree: d.tree } : {}),
    tracking: [...new Set(d.tracking)].slice(0, 20),
    tries,
    failures,
    // Failed every time out of 3: high. 2 of 3: medium. A case that sends a form runs once (no repeat enquiries): medium.
    confidence: verdict.status !== "failed" ? "high" : failures >= 3 ? "high" : failures === 2 || tries === 1 ? "medium" : "low",
    ms: d.ms,
    ...(d.stopped.length ? { note: `Safe mode stopped: ${d.stopped.slice(0, 3).join("; ")}` } : {}),
    ...(verdict.status === "failed" && secondMethod(d, failures) ? { confirmedBy: secondMethod(d, failures) } : {}),
  };
}

export async function runAiTester(o: TesterOptions): Promise<{ report: TesterReport; findings: Finding[] }> {
  const started = new Date().toISOString();
  const browser = o.browser ?? (await chromium.launch());
  const notes: string[] = [];
  const retries = o.retries ?? 2;
  await mkdir(o.artifactsDir, { recursive: true });
  await mkdir(o.workDir, { recursive: true });
  try {
    // 1. Explore
    o.log("AI tester: exploring the site like a new visitor");
    const exploreCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const site = await explore(exploreCtx, o.startUrl, o.brain, { maxPages: o.maxPages ?? 12, artifactsDir: o.artifactsDir, log: o.log, signal: o.signal, urls: o.urls });
    await exploreCtx.close().catch(() => {});

    // Test files for each upload form, copied next to the report so they can be seen.
    const fileSets = new Map<string, FileSet>();
    let setNo = 0;
    for (const p of site.pages) {
      for (const c of p.components.filter((x) => x.kind === "file-upload")) {
        const dir = path.join(o.workDir, `files-${++setNo}`);
        await mkdir(dir, { recursive: true });
        const set = await makeFileSet(dir, String(c.meta?.accept ?? ""), 3, `${String(c.meta?.hint ?? "")} ${p.heading} ${p.title}`);
        for (const f of set.good) await copyFile(f.path, path.join(o.artifactsDir, `tool-ai-tester-input-${setNo}-${f.name}`)).catch(() => {});
        fileSets.set(fileKey(p.url, c), set);
      }
    }

    // 2. Plan
    o.log("AI tester: writing the test plan");
    const ruleCases = planCases({ site, fileSets, login: o.login, sendForms: Boolean(o.sendForms), product: o.product ?? "website", testEmail: o.testEmail });
    const budget = Math.max(3, Math.min(o.budget ?? 15, 60));
    const ai = o.aiPlan !== false && o.brain.kind !== "rules" ? await aiCases(o.brain, site, ruleCases, Math.min(budget, 15), Boolean(o.sendForms), o.log) : [];
    const goals = o.goals ? goalCases(o.goals, site, budget) : [];
    const plan = [...ruleCases, ...ai, ...goals];
    if (!plan.length) notes.push("Nothing on the pages a tester could try (no forms, uploads, search, cart or pop-ups were found).");
    if ((ai.length || goals.length) && o.brain.kind === "rules") notes.push("The exploratory cases need an AI model (Claude key or a local Ollama model).");

    // 3. Act + 4. Verify
    const cases: CaseResult[] = [];
    for (const tc of plan) {
      o.signal?.throwIfAborted();
      if (tc.sends && !o.sendForms && !tc.testMode) {
        cases.push({
          id: tc.id, kind: tc.kind, title: tc.title, url: tc.url, why: tc.why, expected: tc.expected,
          actual: "Not sent: safe mode does not send real enquiries. Turn on \"Send forms\" for a test site or your own site.",
          status: "skipped", severity: tc.severity, by: tc.by, steps: [], outputs: [], consoleErrors: [], failedRequests: [], tries: 0, failures: 0, confidence: "low", ms: 0,
        });
        continue;
      }
      o.log(`AI tester: ${tc.title}`);
      if (tc.kind === "ai-goal") {
        if (o.brain.kind === "rules") {
          cases.push({ id: tc.id, kind: tc.kind, title: tc.title, url: tc.url, why: tc.why, expected: tc.expected, actual: "Skipped: the exploratory tester needs an AI model (set ANTHROPIC_API_KEY or OLLAMA_URL in .env).", status: "skipped", severity: tc.severity, by: "ai", steps: [], outputs: [], consoleErrors: [], failedRequests: [], tries: 0, failures: 0, confidence: "low", ms: 0 });
          continue;
        }
        const t0 = Date.now();
        const files = [...fileSets.entries()].find(([k]) => k.startsWith(`${tc.url}|`))?.[1] ?? [...fileSets.values()][0];
        const r = await exploreGoal({ browser, brain: o.brain, url: tc.url, goal: tc.goal ?? tc.title, budget: tc.budget ?? budget, files, artifactsDir: o.artifactsDir, id: tc.id, mode: o.sendForms ? "forms" : "uploads", log: o.log, signal: o.signal });
        const objective = r.pageErrors.length > 0 || r.failedRequests.length > 0 || r.outputs.some((x) => x.checks.some((c) => !c.ok));
        let failures = r.verdict === "failed" || r.bugs.length ? 1 : 0;
        let tries = 1;
        // A bug the explorer saw is replayed with the same steps; only what comes back again is "confirmed".
        if (failures && r.actions.length > 1 && objective) {
          for (let k = 0; k < retries; k++) {
            const again = await runCase({ ...tc, steps: r.actions.slice(1) }, { browser, artifactsDir: o.workDir, mode: o.sendForms ? "forms" : "uploads", log: o.log, signal: o.signal, pause: 300 });
            tries++;
            if (again.pageErrors.length || again.failedRequests.some((x) => /^5\d\d/.test(x)) || again.outputs.some((x) => x.checks.some((c) => !c.ok)) || again.steps.some((s) => !s.ok)) failures++;
          }
        }
        const bug = r.bugs[0];
        // Safe mode stopped a request on the way: the result is "could not test", never a bug.
        if (failures && r.stopped.length) {
          cases.push({
            id: tc.id, kind: tc.kind, title: tc.title, url: tc.url, why: tc.why, expected: bug?.expected ?? tc.expected,
            actual: `Could not test (blocked by safe mode): ${r.stopped[0]}.${bug ? ` The tester then saw: ${bug.title}.` : ""}`,
            status: "blocked", severity: bug?.severity ?? tc.severity, by: "ai", steps: r.steps, outputs: r.outputs, consoleErrors: [...r.pageErrors, ...r.consoleErrors].slice(0, 20), failedRequests: r.failedRequests, tries, failures: 0,
            confidence: "low", ms: Date.now() - t0, note: `Safe mode stopped: ${r.stopped.slice(0, 3).join("; ")}`,
          });
          continue;
        }
        cases.push({
          id: tc.id, kind: tc.kind, title: tc.title, url: tc.url, why: tc.why, expected: bug?.expected ?? tc.expected,
          actual: bug ? `${bug.title}: ${bug.actual}` : r.verdict === "failed" ? "The goal could not be done." : r.verdict === "passed" ? "Everything tried worked." : `Explored ${r.steps.length} step(s) without finding a problem.`,
          status: failures ? "failed" : "passed",
          severity: (bug?.severity ?? tc.severity),
          by: "ai", steps: r.steps, outputs: r.outputs, consoleErrors: [...r.pageErrors, ...r.consoleErrors].slice(0, 20), failedRequests: r.failedRequests, tries, failures,
          confidence: failures >= 3 ? "high" : failures === 2 ? "medium" : "low",
          ms: Date.now() - t0,
          ...(r.stopped.length ? { note: `Safe mode stopped: ${r.stopped.slice(0, 3).join("; ")}` } : {}),
        });
        continue;
      }
      // Test mode reads only: the form is sent, and the request is stopped in the browser.
      const mode = tc.testMode ? "none" : MODE[tc.kind] ?? "none";
      const runOpts = { browser, artifactsDir: o.artifactsDir, mode, log: o.log, signal: o.signal };
      const first = await runCase(tc, runOpts);
      let verdict = judge(tc, first);
      let tries = 1;
      let failures = verdict.status === "failed" ? 1 : 0;
      // Verify: a failure is done again in a fresh browser before it is believed.
      if (verdict.status === "failed" && !tc.sends) {
        for (let k = 0; k < retries; k++) {
          const again = await runCase(tc, { ...runOpts, artifactsDir: o.workDir });
          tries++;
          if (judge(tc, again).status === "failed") failures++;
        }
        if (failures === 1) {
          verdict = { status: "passed", actual: `Failed once, then worked ${tries - 1} times: a one-off hiccup, not reported as a bug. First failure: ${verdict.actual}` };
        }
      }
      // Safe mode stopped a request: could not test, never a bug. Not in test mode, where stopping it
      // is the test, and not for a form that should have refused bad details: that it tried to send
      // them at all is the bug, and safe mode stopping the send is how it was seen.
      const sendIsTheBug = /tried to send the bad details/.test(verdict.actual);
      if (verdict.status === "failed" && first.stopped.length && !tc.testMode && !sendIsTheBug) {
        verdict = { status: "blocked", actual: `Could not test (blocked by safe mode): ${first.stopped[0]}. Without safe mode the test would have seen: ${verdict.actual}` };
        failures = 0;
      }
      cases.push(toResult(tc, first, verdict, tries, failures));
    }

    // Human-eye review
    const reviews = o.review === false ? [] : await reviewPages(browser, o.brain, pagesToReview(site, o.reviewPages ?? 4), o.artifactsDir, o.log, o.signal);

    // What changed since the last AI test.
    let changes: TesterReport["changes"];
    if (o.previous) {
      const before = new Map(o.previous.cases.map((c) => [c.title, c.status]));
      changes = { newFailures: [], nowPassing: [], stillFailing: [] };
      for (const c of cases) {
        const was = before.get(c.title);
        if (c.status === "failed" && was !== "failed") changes.newFailures.push(c.title);
        if (c.status === "failed" && was === "failed") changes.stillFailing.push(c.title);
        if (c.status === "passed" && was === "failed") changes.nowPassing.push(c.title);
      }
    }

    const report: TesterReport = {
      version: 1,
      startedAt: started,
      finishedAt: new Date().toISOString(),
      site,
      brain: o.brain.label,
      cases,
      reviews,
      ...(changes ? { changes } : {}),
      safeMode: !o.sendForms,
      notes,
    };
    return { report, findings: findingsFrom(report) };
  } finally {
    if (!o.browser) await browser.close().catch(() => {});
  }
}
