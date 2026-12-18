import { appendFile, copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { chromium, firefox, webkit, type Browser } from "playwright";
import type { Finding } from "../types.js";
import type { Login, RoleLogin } from "../types.js";
import { crmSuite } from "./crm-suite.js";
import { decide, screenJudge } from "./decide.js";
import { explore } from "./discover.js";
import { exploreGoal } from "./explorer.js";
import { autoGoals, createEditDelete, emailCases, forgotLinkCase, formErrorCases, plainResult, requirementCases, roleAccessCases, settleRequirement, signedInCases, signedOnly, signInFresh } from "./features.js";
import { AUTO_CLAIMS, fileKey, judge, NO_REQUEST_TEXT, planCases, TOOL_ERROR_TEXT } from "./flows.js";
import type { Brain } from "./llm.js";
import { aiCases, goalCases } from "./planner.js";
import { notApplicable } from "./feature-detect.js";
import { findingsFrom } from "./report.js";
import { pagesToReview, reviewPages } from "./review.js";
import { runCase, type RunData } from "./runner.js";
import type { WriteMode } from "./safety.js";
import { makeFileSet, type FileSet } from "./testfiles.js";
import { makeEdgeFiles } from "./edge-files.js";
import { claimsOf, journeysLine, limitsOf } from "./tool-coverage.js";

/** Round 11 (B9): tool pages that get the awkward-file tests (the first ones found). */
const EDGE_TOOL_PAGES = 6;
import type { CaseKind, CaseResult, SiteMap, TestCase, TesterReport } from "./types.js";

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
  /** Round 7: the signed-in browser state of the sign-in this test proved (the scan's). */
  storageState?: unknown;
  /** Round 7: the saved login itself, to sign in afresh (and prove it) when no proven state is given. */
  fullLogin?: Login;
  /** Round 7: other accounts (roles) to check what each can open. */
  roles?: RoleLogin[];
  /** Round 7: the test mailbox (Mailpit), for the email and one-time code checks. */
  mailUrl?: string;
  /** Round 7: "This is a test copy": create, edit and delete run, forms are sent, and the test cleans up. */
  testCopy?: boolean;
  /** Round 7: the owner's requirements, one per line, turned into tasks with expected results. */
  requirements?: string;
  /** Round 9: the goals came from the project's test plan (its journeys and risks). */
  goalsFromPlan?: boolean;
  /** Round 7: the exploratory agent runs by default (its own goals when none are given). Off: false. */
  explore?: boolean;
}

const MODE: Partial<Record<CaseKind, WriteMode>> = {
  "upload-convert": "uploads",
  "upload-wrong-type": "uploads",
  "upload-nothing": "uploads",
  "upload-several": "uploads",
  // Round 11 (Lucky B9 to B13): awkward files, the page's promises, each control, keyboard only.
  "upload-edge": "uploads",
  "tool-claim": "uploads",
  "tool-controls": "uploads",
  "tool-keyboard": "uploads",
  "tool-browser": "uploads",
  login: "forms",
  "login-wrong-password": "forms",
  logout: "forms",
  "two-tabs": "forms",
  "contact-submit": "forms",
  "contact-spam": "forms",
  search: "forms",
  "search-nothing": "forms",
  // Round 12: odd text in the search box, and each control of a page (a Save or an assistant's
  // send goes out only where forms may be sent; elsewhere test mode stops it and says so).
  "search-hostile": "forms",
  "page-controls": "forms",
  "canvas-3d": "none",
  "filters-sort": "forms",
  pagination: "forms",
  "cart-checkout": "forms",
  "store-journey": "forms",
  // Only the cart changes (each product is put in and taken out again): nothing is ordered.
  "shop-catalogue": "forms",
  "cart-quantity": "forms",
  "cart-coupon": "forms",
  "cookie-banner": "forms",
  "chat-widget": "forms",
  modal: "forms",
  // Validation cases read only: if a form sends bad details with no warning, that is the finding.
  "signup-validation": "none",
  "contact-validation": "none",
  // Round 10: types into the form with the keyboard and stops at the send button.
  "keyboard-form": "none",
  "forgot-password": "none",
  newsletter: "none",
  // Round 7: read-only too. The offline and server-error cases make the failure up in the browser.
  "open-record": "none",
  "signed-out-blocked": "none",
  "forgot-password-link": "none",
  requirement: "none",
  "form-combos": "none",
  "form-offline": "none",
  "form-server-error": "none",
};

/**
 * How a second, different method confirmed a failure (round 6: a High or Critical needs one): the
 * case failed again in a fresh browser, and the network log, the browser's error log, the page's
 * own title or the file's bytes show the same problem. A failure read only from the screen's text
 * has no second method, and goes to "Needs manual check".
 */
export function secondMethod(d: Pick<RunData, "steps" | "failedRequests" | "pageErrors" | "outputs" | "proof">, failures: number): string | undefined {
  // Round 7 (Lucky): a High or Critical needs 3 repeats out of 3, each alone in a fresh browser.
  if (failures < 3) return undefined;
  const bad = d.steps.find((s) => !s.ok)?.error ?? "";
  if (d.proof) return `Failed 3 times out of 3, each alone in a fresh browser, and ${d.proof}`;
  const http = /answered with an error \(HTTP (\d+)\)/.exec(bad);
  if (http) return `Failed 3 times out of 3, each alone in a fresh browser, and the server's own answer was HTTP ${http[1]}`;
  if (/shows a "page not found" screen/.test(bad)) return "Failed 3 times out of 3, each alone in a fresh browser, and the page's own title or heading says it was not found";
  const five = d.failedRequests.find((r) => /^5\d\d/.test(r));
  if (five) return `Failed 3 times out of 3, each alone in a fresh browser, and the network log shows the server error (${five.split(" ")[0]})`;
  if (d.pageErrors.length) return "Failed 3 times out of 3, each alone in a fresh browser, and the browser's own error log shows the error";
  if (d.outputs.some((o) => o.checks.some((c) => !c.ok))) return "Failed 3 times out of 3, each alone in a fresh browser, and the file's own bytes show the problem";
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
    messages: [...new Set([...(d.seen ?? []), ...d.messages])].slice(0, 10),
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
    ...(tc.kind === "double-submit" && d.second && !/did not reach/.test(d.second) && verdict.status !== "blocked" ? { pressedTwice: true } : {}),
    ...(d.toolControls ? { controls: { total: d.toolControls.total, tried: d.toolControls.tried.length } } : {}),
  };
}

/** Round 9: products that get the CRM suite on a test copy. */
const CRM_LIKE = new Set(["crm", "saas", "webapp"]);

/** Round 8: fewer real steps than this, and an exploratory goal is "Needs manual check", never Passed. */
/** Round 11 (Lucky A6: "an exploration of 0 to 4 steps is never Passed"): fewest real steps for a pass. */
export const MIN_EXPLORE_STEPS = 5;

/** What the explorer did, counted ("12 steps: typed into 3 fields, pressed 4 buttons, opened 3 links, uploaded 1 file"). */
function exploredSummary(actions: TestCase["steps"], real: number): string {
  const n = (k: string) => actions.filter((a) => a.do === k).length;
  const parts = [n("fill") && `typed into ${n("fill")} field${n("fill") === 1 ? "" : "s"}`, n("click") && `pressed or opened ${n("click")} thing${n("click") === 1 ? "" : "s"}`, n("upload") && `uploaded ${n("upload")} time${n("upload") === 1 ? "" : "s"}`, n("select") && `chose from ${n("select")} list${n("select") === 1 ? "" : "s"}`, n("download") && `saved ${n("download")} file${n("download") === 1 ? "" : "s"}`].filter(Boolean);
  return `${real} real step${real === 1 ? "" : "s"}${parts.length ? `: ${parts.join(", ")}` : ""}`;
}

/** A goal case explored (by the AI model, or by GLV's rules without one), with each objective bug replayed. */
async function runGoal(tc: TestCase, o: TesterOptions, ctx: { browser: Browser; fileSets: Map<string, FileSet>; budget: number; retries: number; mode: WriteMode; state?: unknown }): Promise<CaseResult> {
  const t0 = Date.now();
  const files = [...ctx.fileSets.entries()].find(([k]) => k.startsWith(`${tc.url}|`))?.[1] ?? [...ctx.fileSets.values()][0];
  const rules = o.brain.kind === "rules";
  const budget = rules ? Math.min(tc.budget ?? ctx.budget, 15) : tc.budget ?? ctx.budget;
  const state = tc.signedIn ? ctx.state : undefined;
  const r = await exploreGoal({ browser: ctx.browser, brain: o.brain, url: tc.url, goal: tc.goal ?? tc.title, budget, files, artifactsDir: o.artifactsDir, id: tc.id, mode: ctx.mode, log: o.log, signal: o.signal, ...(state ? { storageState: state } : {}) });
  const five = r.failedRequests.find((x) => /^5\d\d/.test(x));
  const objective = Boolean(five) || r.pageErrors.length > 0 || r.outputs.some((x) => x.checks.some((c) => !c.ok));
  let failures = r.verdict === "failed" || r.bugs.length ? 1 : 0;
  let tries = 1;
  // A bug the explorer saw is replayed with the same steps, each time alone in a fresh browser.
  // Only the same evidence counts: the server error again, the browser's error again, or the bad file again.
  if (failures && r.actions.length > 1 && objective) {
    for (let k = 0; k < ctx.retries; k++) {
      const again = await runCase({ ...tc, steps: r.actions.slice(1) }, { browser: ctx.browser, artifactsDir: o.workDir, mode: ctx.mode, log: o.log, signal: o.signal, pause: 300, ...(state ? { storageState: state as string } : {}) });
      tries++;
      const allDone = again.steps.every((s) => s.ok);
      const same = five ? again.failedRequests.some((x) => /^5\d\d/.test(x)) : r.pageErrors.length ? again.pageErrors.length > 0 : again.outputs.some((x) => x.checks.some((c) => !c.ok));
      if (allDone && same) failures++;
    }
  }
  const bug = r.bugs[0];
  const base = { id: tc.id, kind: tc.kind, title: tc.title, url: tc.url, why: tc.why, by: "ai" as const, steps: r.steps, outputs: r.outputs, consoleErrors: [...r.pageErrors, ...r.consoleErrors].slice(0, 20), failedRequests: r.failedRequests, messages: r.messages ?? [], ...(r.har ? { har: r.har } : {}), tries, ms: Date.now() - t0 };
  // Safe mode stopped a request on the way: the result is "could not test", never a bug.
  if (failures && r.stopped.length && !objective) {
    return { ...base, expected: bug?.expected ?? tc.expected, actual: `Could not test (blocked by safe mode): ${r.stopped[0]}.${bug ? ` The tester then saw: ${bug.title}.` : ""}`, status: "blocked", severity: bug?.severity ?? tc.severity, failures: 0, confidence: "low", note: `Safe mode stopped: ${r.stopped.slice(0, 3).join("; ")}` };
  }
  // Round 8 (Lucky: "3 passed tasks but 0 steps explored"): a goal is Passed only after real steps.
  const real = r.steps.filter((s) => s.ok && s.text !== "Finished").length;
  // The rules explorer's bugs are only what the browser proved; one that did not come back is a one-off.
  if (rules && failures === 1 && tries > 1 && real >= MIN_EXPLORE_STEPS) {
    return { ...base, expected: tc.expected, actual: `Explored ${r.steps.length} step(s). ${bug ? `Once: ${bug.title} (${bug.actual}); it did not happen again in ${tries - 1} replays, so it is not reported as a bug.` : "Nothing broke."}`, status: "passed", severity: tc.severity, failures: 0, confidence: "high" };
  }
  const fell = r.brainError ? ` The AI model did not answer (${r.brainError}), so GLV's rules explored instead.` : "";
  // A goal that ends with a file that came back and checked out is proven, however few steps it took
  // (upload, press, save is a whole task); the step minimum is for exploring with nothing to show.
  const proved = r.outputs.length > 0 && r.outputs.every((x) => x.checks.length > 0 && x.checks.every((c) => c.ok));
  if ((!failures || (rules && tries > 1 && failures === 1)) && real < MIN_EXPLORE_STEPS && !proved) {
    const why = r.steps.find((s) => !s.ok)?.error ?? (r.steps.length ? "everything it could try was tried" : "nothing on the page it could try");
    return { ...base, expected: tc.expected, actual: `Needs manual check: the exploratory agent took only ${real} real step${real === 1 ? "" : "s"} (${why}), too few to call this goal tested (at least ${MIN_EXPLORE_STEPS} are needed).${fell}`, status: "blocked", severity: tc.severity, failures: 0, confidence: "low" };
  }
  const did = exploredSummary(r.actions, real);
  // Round 9 (Lucky: "your own screenshot judge (rules first, a model later) behind one decide() function").
  const lastShot = [...r.steps].reverse().find((s) => s.screenshot)?.screenshot;
  const shot = !rules && o.brain.vision && lastShot ? await readFile(path.join(o.artifactsDir, lastShot)).catch(() => undefined) : undefined;
  const dec = await decide({ goal: tc.goal ?? tc.title, expected: tc.expected, ...(r.screen ? { screen: r.screen } : {}), said: failures ? "failed" : r.verdict }, { ...(rules ? {} : { brain: o.brain }), ...(shot ? { shot } : {}) });
  const judged = dec.why ? `Judged by ${dec.by === "model" ? "the AI model, looking at the last screenshot" : "GLV's rules"}: ${dec.why}` : undefined;
  if (!failures && dec.verdict !== "passed" && dec.verdict !== "undecided") {
    const proven = dec.by === "rules" && dec.verdict === "failed" && r.screen ? screenJudge(r.screen)?.verdict === "failed" : false;
    if (proven) {
      return { ...base, expected: tc.expected, actual: `${dec.why} It happened after: ${did}.${fell}`, status: "failed", severity: "medium", failures: 1, confidence: "medium", confirmedBy: "The screen shows an error page, and the server's own HTTP status says so too", ...(judged ? { note: judged } : {}) };
    }
    const why = dec.verdict === "failed" ? (dec.by === "model" ? `Needs manual check: the AI model says the goal was not met (${dec.why}). A model's judgement alone is never reported as a bug.` : `Needs manual check: ${dec.why}`) : dec.why;
    return { ...base, expected: tc.expected, actual: `${why} Explored: ${did}.${fell}`, status: "blocked", severity: tc.severity, failures: 0, confidence: "low", ...(judged ? { note: judged } : {}) };
  }
  const how = rules || r.brainError ? `GLV's rules explored it${rules ? " (no AI model was set up, so the goal's own words were not followed)" : ""}` : `Explored ${r.steps.length} step(s)`;
  return {
    ...base,
    expected: bug?.expected ?? tc.expected,
    actual: `${bug ? `${bug.title}: ${bug.actual}` : r.verdict === "failed" ? "The goal could not be done." : r.verdict === "passed" ? `${rules ? `${how}: ` : ""}everything tried worked (${did}).` : `${how}: ${did}, without finding a problem.`}${fell}`,
    status: failures ? "failed" : "passed",
    severity: bug?.severity ?? tc.severity,
    failures,
    confidence: failures >= 3 ? "high" : failures === 2 ? "medium" : "low",
    ...(failures >= 3 && objective ? { confirmedBy: `Seen 3 of 3 times (found while exploring, then replayed ${tries - 1} times, each alone in a fresh browser), and ${five ? `the network log shows the server error (${five.split(" ")[0]})` : r.pageErrors.length ? "the browser's own error log shows the error" : "the file's own bytes show the problem"}` } : {}),
    ...(r.stopped.length ? { note: `Safe mode stopped: ${r.stopped.slice(0, 3).join("; ")}` } : judged && !failures ? { note: judged } : {}),
  };
}

/** Round 10: tasks that need the form to go out (skipped once the form is known to wait for an email code). */
/** Round 11 (A4): the form's own send, which shows whether it sends a request at all. */
const FIRST_SENDS: CaseKind[] = ["contact-submit", "newsletter"];
/** Round 11 (A4): the tests that need a request to exist. */
const NO_SEND_TESTS: CaseKind[] = ["form-offline", "form-server-error", "form-timeout", "double-submit", "retry-after-error", "refresh-after-submit", "back-after-submit"];
const SENDS: CaseKind[] = ["contact-submit", "contact-spam", "form-offline", "form-server-error", "form-timeout", "retry-after-error", "refresh-after-submit", "back-after-submit", "double-submit"];

/**
 * How early a task runs (Lucky, round 10: "test data, login, money and consent first"): 0 forms
 * that take people's data, 1 sign-in and access, 2 money (cart, coupon, checkout), 3 consent, 4 the rest.
 */
export function riskRank(kind: CaseKind): number {
  if (/^(contact-|form-|signup-|newsletter$|double-submit$|refresh-after-submit$|back-after-submit$|email-arrives$)/.test(kind)) return 0;
  if (/^(login|logout|forgot-password|signed-out-blocked|role-access|session-timeout|open-record)/.test(kind)) return 1;
  if (/^cart-/.test(kind)) return 2;
  if (kind === "cookie-banner") return 3;
  // Round 11 (C-B3): it really signs the test account out, so it runs after everything else.
  if (kind === "two-tabs") return 5;
  return 4;
}

export async function runAiTester(o: TesterOptions): Promise<{ report: TesterReport; findings: Finding[] }> {
  const started = new Date().toISOString();
  // Round 10 (Lucky: "Chrome's Console shows 5 errors ... the tool says no errors"): no "automated
  // browser" flag, so tags that stay quiet for robots (ads, analytics) run as for a visitor.
  const browser = o.browser ?? (await chromium.launch({ args: ["--disable-blink-features=AutomationControlled"] }));
  const notes: string[] = [];
  const engines: Engines = new Map();
  const retries = o.retries ?? 2;
  const testCopy = Boolean(o.testCopy);
  // A test copy may be written to: forms are sent too.
  const sendForms = Boolean(o.sendForms) || testCopy;
  const leftovers: string[] = [];
  await mkdir(o.artifactsDir, { recursive: true });
  await mkdir(o.workDir, { recursive: true });
  try {
    // 1. Explore
    o.log("AI tester: exploring the site like a new visitor");
    const exploreCtx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const site = await explore(exploreCtx, o.startUrl, o.brain, { maxPages: o.maxPages ?? 12, artifactsDir: o.artifactsDir, log: o.log, signal: o.signal, urls: o.urls });
    await exploreCtx.close().catch(() => {});

    // 1b. Round 7 (Lucky): signed in, the features behind the login. The sign-in is the one this
    // test proved (the scan's), or a fresh one proved here; never an old saved session.
    let signInState: TesterReport["signIn"];
    let state: unknown;
    let signed: SiteMap | undefined;
    let loginPath = "/";
    const web = o.fullLogin?.kind === "web" ? o.fullLogin : undefined;
    if (o.storageState) {
      state = o.storageState;
      signInState = { ok: true, how: "the sign-in proven earlier in this test" };
    } else if (web) {
      o.log("AI tester: signing in with the saved login (checked again, not reused)");
      const s = await signInFresh(browser, web, o.log, { mailUrl: o.mailUrl, signal: o.signal });
      if (s.state) {
        state = s.state;
        signInState = { ok: true, ...(s.how ? { how: s.how } : {}) };
      } else {
        signInState = { ok: false, error: s.error };
        notes.push(`Sign-in failed: the signed-in tasks were not run (${s.error ?? "unknown reason"}).`);
      }
    }
    if (web?.loginUrl) {
      try {
        loginPath = new URL(web.loginUrl, o.startUrl).pathname;
      } catch {
        /* keep "/" */
      }
    }
    if (state) {
      o.log("AI tester: exploring the signed-in app");
      const inCtx = await browser.newContext({ viewport: { width: 1366, height: 900 }, storageState: state as string });
      signed = await explore(inCtx, o.startUrl, o.brain, { maxPages: Math.min(o.maxPages ?? 12, 10), artifactsDir: o.artifactsDir, log: o.log, signal: o.signal, urls: o.urls, signedIn: true, prefix: "explore-in" });
      await inCtx.close().catch(() => {});
      if (signInState) signInState.pages = signedOnly(signed, site).length;
    }

    // Test files for each upload form, copied next to the report so they can be seen.
    const fileSets = new Map<string, FileSet>();
    let setNo = 0;
    for (const p of site.pages) {
      for (const c of p.components.filter((x) => x.kind === "file-upload")) {
        const dir = path.join(o.workDir, `files-${++setNo}`);
        await mkdir(dir, { recursive: true });
        const set = await makeFileSet(dir, String(c.meta?.accept ?? ""), 3, `${String(c.meta?.hint ?? "")} ${p.heading} ${p.title}`);
        // Round 11 (Lucky B9, B10, B12): the page's own limits and promises, and the awkward files to try
        // (on the first 6 tool pages, so a site with many tools still finishes in reasonable time).
        const words = `${String(c.meta?.hint ?? "")} ${p.heading} ${p.excerpt}`;
        set.limits = limitsOf(words);
        set.claims = claimsOf(words);
        if (setNo <= EDGE_TOOL_PAGES) set.edge = await makeEdgeFiles(set, dir, set.limits).catch(() => []);
        for (const f of [...set.good, ...(set.pages4 ? [set.pages4] : [])]) await copyFile(f.path, path.join(o.artifactsDir, `tool-ai-tester-input-${setNo}-${f.name}`)).catch(() => {});
        fileSets.set(fileKey(p.url, c), set);
      }
    }

    // 2. Plan
    o.log("AI tester: writing the test plan");
    const ruleCases = planCases({ site, fileSets, login: o.login, sendForms, product: o.product ?? "website", testEmail: o.testEmail });
    const forgot = forgotLinkCase(site);
    const extra: TestCase[] = [
      ...(forgot ? [forgot] : []),
      ...formErrorCases(site, fileSets, o.testEmail),
      ...(signed ? signedInCases(signed, site, { sendForms, product: o.product ?? "website", testEmail: o.testEmail }) : []),
    ];
    const budget = Math.max(3, Math.min(o.budget ?? 15, 60));
    const ai = o.aiPlan !== false && o.brain.kind !== "rules" ? await aiCases(o.brain, site, ruleCases, Math.min(budget, 15), sendForms, o.log) : [];
    // Round 7 (Lucky): the exploratory agent runs by default, with its own goals when none are given.
    const given = (o.goals ?? "").trim();
    const own = o.explore === false ? [] : autoGoals(site, budget, signed && signedOnly(signed, site).length ? { ...signed, pages: signedOnly(signed, site) } : undefined);
    // GLV's rules explore the same way whatever the goal says: one session per start page is enough.
    const goals = given ? goalCases(given, site, budget) : o.brain.kind === "rules" ? own.filter((g, i) => own.findIndex((x) => x.url === g.url && Boolean(x.signedIn) === Boolean(g.signedIn)) === i) : own;
    const reqs = o.requirements?.trim() ? requirementCases(o.requirements, [site, ...(signed ? [{ ...signed, pages: signedOnly(signed, site) }] : [])], { ai: o.brain.kind !== "rules", budget }) : [];
    // Round 10 (Lucky: "Risk-based order: test data, login, money and consent first"): the tasks that
    // touch people's data, sign-in, money and consent run first; the order inside each group is kept.
    const plan = [...ruleCases, ...extra, ...ai, ...goals, ...reqs].map((tc, i) => ({ tc, i })).sort((a, b) => riskRank(a.tc.kind) - riskRank(b.tc.kind) || a.i - b.i).map((x) => x.tc);
    if (!plan.length) notes.push("Nothing on the pages a tester could try (no forms, uploads, search, cart or pop-ups were found).");
    if (goals.length && !given) notes.push(`No goals were given, so the exploratory agent made ${goals.length} of its own from what it found${o.brain.kind === "rules" ? " (GLV's rules explored them: no AI model is set up)" : ""}.`);
    if (ai.length && o.brain.kind === "rules") notes.push("The AI's own cases need an AI model (Claude key or a local Ollama model).");

    // 3. Act + 4. Verify
    const cases: CaseResult[] = [];
    const later: TestCase[] = [];
    /** Round 11 (A4): pages whose form sent no request when sent (url → the task that saw it). */
    const noRequest = new Map<string, string>();
    for (const tc of plan) {
      o.signal?.throwIfAborted();
      if (tc.sends && !sendForms && !tc.testMode) {
        cases.push(plainResult(tc, "skipped", "Not sent: safe mode does not send real enquiries. Turn on \"Send forms\" for a test site or your own site."));
        continue;
      }
      if (tc.signedIn && !state) {
        cases.push(plainResult(tc, "blocked", "Could not test (sign-in failed): the signed-in browser was not available."));
        continue;
      }
      // Round 9 (Lucky: "report Could not test (email verification needed)"): once a form's Send is
      // found waiting for an email code, its other tasks are not tried one by one (each would only
      // say the same thing): the first one says why, the rest are skipped.
      // Round 10: only the tasks that need the form to go out; the form's own field checks (a field left
      // empty, a wrong email) still run, because the form checks them before it asks for the code.
      // When Send itself stays greyed out until the code is typed, no task can press it: the field checks are skipped too.
      const presses = tc.steps.some((x) => x.do === "click" && x.target === "@submit");
      const waits = presses && cases.find((c) => c.url === tc.url && c.status === "blocked" && /email verification needed/i.test(c.actual) && (SENDS.includes(tc.kind) || /greyed out|disabled/i.test(c.actual)));
      // Item 15 (Lucky: "Handle the email Verify step (use a test inbox)"): with the test mailbox on
      // and sending allowed, the task runs and presses Verify, reads the code and types it. It is
      // skipped only when that was tried on this form and the code did not come.
      const verifyHere = Boolean(waits && o.mailUrl && sendForms && !/test mailbox/i.test(waits.actual));
      if (waits && !verifyHere) {
        const why = SENDS.includes(tc.kind) ? "this form cannot be sent until the email is verified with a code" : "the form's Send button stays greyed out until the email is verified with a code, so it cannot be pressed to check this field";
        cases.push(plainResult(tc, "skipped", `Not run: ${why} (see "${waits.title}": Could not test, email verification needed). Turn on the test mailbox for a test copy to run it.`));
        continue;
      }
      // A requirement that is about other tasks is settled once they have run.
      if (tc.kind === "requirement" && !tc.steps.length) {
        later.push(tc);
        continue;
      }
      o.log(`AI tester: ${tc.title}`);
      // Round 11 (Lucky A3): a journey from the test plan or a goal the AI wrote names a feature the
      // site does not have (no contact form, no cart): "Not applicable", never run, never a bug.
      if (tc.kind === "ai-goal" && !tc.id.startsWith("auto")) {
        const na = notApplicable(tc.goal ?? tc.title, [site, signed]);
        if (na) {
          cases.push(plainResult(tc, "skipped", na));
          continue;
        }
      }
      // Round 11 (Lucky A4): a form that works on the page and sends no request cannot lose its
      // connection, get a server error or be sent twice: those tests are not run on it.
      const noReq = !/tool/.test(tc.id) && NO_SEND_TESTS.includes(tc.kind) ? noRequest.get(tc.url) : undefined;
      if (noReq) {
        cases.push(plainResult(tc, "skipped", `Not applicable: this form works on the page and sends no request (see "${noReq}"), so a lost connection, a server error or a double send cannot affect it.`));
        continue;
      }
      if (tc.kind === "ai-goal") {
        cases.push(await runGoal(tc, o, { browser, fileSets, budget, retries, mode: sendForms ? "forms" : "uploads", state }));
        continue;
      }
      // Test mode reads only: the form is sent, and the request is stopped in the browser.
      // A case that adds files to a tool may upload them (round 8: the error cases of a tool too).
      const kindMode = MODE[tc.kind] ?? "none";
      // A field check on a form that asks for an email code first sends the code request too, so it
      // runs like a send (the owner allowed sending, and the code goes to the test mailbox).
      const mode = verifyHere ? "forms" : tc.testMode ? "none" : kindMode === "none" && tc.steps.some((x) => x.do === "upload") ? "uploads" : kindMode;
      const runOpts = { browser, artifactsDir: o.artifactsDir, mode, log: o.log, signal: o.signal, ...(o.mailUrl ? { mailUrl: o.mailUrl } : {}), ...(tc.signedIn && state ? { storageState: state as string } : {}) };
      // Round 11 (Lucky B13): a case for Firefox or WebKit runs in that browser (started once, when first needed).
      if (tc.engine) {
        const eng = await engineBrowser(engines, tc.engine);
        if ("missing" in eng) {
          const v = judge(tc, { ...emptyRun(tc), engineMissing: eng.missing });
          cases.push(plainResult(tc, v.status, v.actual));
          continue;
        }
        runOpts.browser = eng.browser;
      }
      let first = await runCase(tc, runOpts);
      // Item 15: the first task to meet a form's Verify step ran without sending. With the test mailbox
      // on and sending allowed, it runs again the way the later tasks on that form do: it verifies.
      if (!verifyHere && o.mailUrl && sendForms && mode !== "forms" && mode !== "test-copy" && first.steps.some((x) => !x.ok && /Turn on "Send forms" for a test copy/.test(x.error ?? "")))
        first = await runCase(tc, { ...runOpts, mode: "forms" });
      let verdict = judge(tc, first);
      let tries = 1;
      let failures = verdict.status === "failed" ? 1 : 0;
      let last = first;
      // Verify: a failure is done again, each time alone in a fresh browser, before it is believed.
      // (Round 11: the two-tabs test signs the account out, so it cannot be done again with the same session.)
      if (verdict.status === "failed" && !tc.sends && tc.kind !== "two-tabs") {
        for (let k = 0; k < retries; k++) {
          const again = await runCase(tc, { ...runOpts, artifactsDir: o.workDir });
          tries++;
          if (judge(tc, again).status === "failed") {
            failures++;
            last = again;
          }
        }
        if (failures === 1 && tries > 1) {
          verdict = { status: "passed", actual: `Failed once, then worked ${tries - 1} time${tries - 1 === 1 ? "" : "s"}: a one-off hiccup, not reported as a bug. First failure: ${verdict.actual}` };
        }
      }
      // Safe mode stopped a request: could not test, never a bug. Not in test mode, where stopping it
      // is the test, and not for a form that should have refused bad details: that it tried to send
      // them at all is the bug, and safe mode stopping the send is how it was seen.
      const sendIsTheBug = /tried to send the bad details|^No check before sending/.test(verdict.actual);
      if (verdict.status === "failed" && first.stopped.length && !tc.testMode && !sendIsTheBug) {
        verdict = { status: "blocked", actual: `Could not test (blocked by safe mode): ${first.stopped[0]}. Without safe mode the test would have seen: ${verdict.actual}` };
        failures = 0;
      }
      if (verdict.actual.startsWith(TOOL_ERROR_TEXT)) {
        // Round 11 (Lucky C1): logged for GLV with the step and error, never a bug of the site.
        o.log(`AI tester: GLV tool error (ours, not the site's) in "${tc.title}": ${verdict.actual}`);
        await appendFile(path.join(o.artifactsDir, "tool-errors.log"), `${new Date().toISOString()} ${tc.id} ${tc.url}\n${verdict.actual}\n${JSON.stringify(tc.steps)}\n\n`).catch(() => {});
      }
      // Round 11 (A4): what the form's send saw, for its later error tests.
      if (FIRST_SENDS.includes(tc.kind) && !noRequest.has(tc.url)) {
        const sentAny = Boolean((first.formStopped ?? []).length || (first.sends ?? []).length || (first.tried ?? []).length || first.docSend);
        if (!sentAny && (verdict.actual.startsWith(NO_REQUEST_TEXT) || /sent nothing the test could see/.test(verdict.actual))) noRequest.set(tc.url, tc.title);
      }
      // The second method (the raw page, the network log) of the last failed run counts too.
      cases.push(toResult(tc, { ...first, ...(last.proof && !first.proof ? { proof: last.proof } : {}) }, verdict, tries, failures));
    }

    // Round 7: roles, create / edit / delete on a test copy, and emails.
    const inside = signed ? signedOnly(signed, site) : [];
    if (state && o.roles?.length && inside.length) {
      cases.push(...(await roleAccessCases({ browser, roles: o.roles, pages: inside, loginPath, log: o.log, mailUrl: o.mailUrl, signal: o.signal })));
    }
    if (state && inside.length) {
      if (testCopy) {
        o.log("AI tester: test copy: create, edit and delete a record, then clean up");
        const crud = await createEditDelete({ browser, state, pages: inside, artifactsDir: o.artifactsDir, log: o.log, signal: o.signal });
        if (crud.result) cases.push(crud.result);
        leftovers.push(...crud.leftovers);
        // Round 9 (Lucky: "a CRM suite, in test copy mode with clean-up").
        if (CRM_LIKE.has(o.product ?? "")) {
          o.log("AI tester: test copy: CRM suite (duplicates, search, export, pipeline, notes, emails, field rules, dashboard, privacy, bulk), then clean up");
          const crm = await crmSuite({ browser, state, pages: inside, artifactsDir: o.artifactsDir, log: o.log, signal: o.signal, ...(o.mailUrl ? { mailUrl: o.mailUrl } : {}) });
          cases.push(...crm.results);
          leftovers.push(...crm.leftovers);
        }
      } else if (inside.some((p) => p.components.some((c) => c.kind === "add-record"))) {
        const p = inside.find((x) => x.components.some((c) => c.kind === "add-record"))!;
        cases.push(plainResult({ id: "crud", kind: "create-edit-delete", title: "Create, edit and delete a record", why: `${p.url} can add records.`, url: p.url, steps: [], expected: "A new record is saved, changed and deleted.", severity: "high", by: "rules" }, "skipped", 'Not run: it changes data. Turn on "This is a test copy" (a test server or a copy of the site) to run it; the test cleans up after itself.'));
        if (CRM_LIKE.has(o.product ?? "")) cases.push(plainResult({ id: "crm-suite", kind: "crm-duplicates", title: "CRM suite: duplicates, search, import and export, pipeline, bulk actions, notes, emails, field rules, dashboard, privacy", why: `${p.url} can add records.`, url: p.url, steps: [], expected: "Each CRM feature works on a test copy, and the test cleans up after itself.", severity: "medium", by: "rules" }, "skipped", 'Not run: it adds, changes and deletes records. Turn on "This is a test copy" (a test server or a copy of the CRM) to run it.'));
      }
    }
    const mail = await emailCases({ browser, site, mailUrl: o.mailUrl, username: web?.username ?? o.login?.username, allowed: testCopy || Boolean(o.sendForms), testCopy, log: o.log, signal: o.signal, artifactsDir: o.artifactsDir });
    cases.push(...mail.results);
    leftovers.push(...mail.leftovers);
    for (const tc of later) cases.push(settleRequirement(tc, cases));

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
    if (leftovers.length) notes.push(`Left on the test copy (clean up by hand): ${leftovers.join(" ")}`);
    // Round 11 (Lucky B7): how many tool pages had their main journey run, of all found.
    const journeys = journeysLine(site, cases);
    if (journeys) notes.push(journeys);
    const edgePages = [...fileSets.values()].filter((s) => s.edge?.length).length;
    if (edgePages) notes.push(`Awkward files (password-protected, damaged, empty, long, odd names${[...fileSets.values()].some((s) => s.limits?.files || s.limits?.mb) ? ", at the page's own limits" : ""}) were tried on ${edgePages} of ${fileSets.size} tool page${fileSets.size === 1 ? "" : "s"}. HEIC pictures are not in the set yet: the server image needs libheif to make one.`);
    // Round 11 (Lucky B10, B12): the limits the pages state, and the promises only a person can check.
    const limitWords = [...new Set([...fileSets.values()].flatMap((s) => s.limits?.said ?? []))];
    if (limitWords.length) notes.push(`Limits read from the tool pages, and tested at and over the limit where it is safe to: ${limitWords.slice(0, 5).map((w) => `"${w}"`).join(", ")}.`);
    const byHand = [...new Map([...fileSets.values()].flatMap((s) => s.claims ?? []).filter((c) => !AUTO_CLAIMS.includes(c.kind)).map((c) => [c.kind, c] as const)).values()];
    if (byHand.length) notes.push(`Promises for a person to check (they cannot be seen from outside): ${byHand.map((c) => `"${c.said}": ${c.how}`).join("; ")}.`);
    const controls = cases.filter((c) => c.kind === "tool-controls" && c.controls).map((c) => c.controls!);
    if (controls.length) {
      const total = controls.reduce((n, c) => n + c.total, 0);
      const tried = controls.reduce((n, c) => n + c.tried, 0);
      notes.push(`Controls tested: ${tried} of ${total} on ${controls.length} tool page${controls.length === 1 ? "" : "s"} (each button, list, switch and slider of the tool pressed or changed once).`);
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
      safeMode: !sendForms,
      notes,
      ...(goals.length ? { goalsBy: given ? (o.goalsFromPlan ? ("plan" as const) : ("you" as const)) : ("tool" as const) } : {}),
      ...(testCopy ? { testCopy } : {}),
      ...(leftovers.length ? { leftovers } : {}),
      ...(signInState ? { signIn: signInState } : {}),
    };
    return { report, findings: findingsFrom(report) };
  } finally {
    if (!o.browser) await browser.close().catch(() => {});
    for (const b of engines.values()) await b.then((x) => ("browser" in x ? x.browser.close() : undefined)).catch(() => {});
    engines.clear();
  }
}

type Engines = Map<string, Promise<{ browser: Browser } | { missing: string }>>;

/** Round 11 (B13): Firefox and WebKit, started once per test (each test has its own) when a case needs them. */
function engineBrowser(engines: Engines, engine: "firefox" | "webkit"): Promise<{ browser: Browser } | { missing: string }> {
  let got = engines.get(engine);
  if (!got) {
    got = (engine === "firefox" ? firefox : webkit)
      .launch()
      .then((browser) => ({ browser }))
      .catch((e: Error) => ({ missing: e.message.split("\n")[0].slice(0, 160) }));
    engines.set(engine, got);
  }
  return got;
}

/** A run record with nothing in it, to judge a case that could not start. */
function emptyRun(tc: TestCase): RunData {
  return { steps: [], outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], stopped: [], tracking: [], messages: [], downloads: 0, finalUrl: tc.url, finalText: "", ms: 0 };
}
