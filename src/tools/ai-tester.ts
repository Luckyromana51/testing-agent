import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runAiTester } from "../tester/index.js";
import { planGoals } from "../test-plan.js";
import { pickBrain } from "../tester/llm.js";
import { proofOf } from "../tester/proof.js";
import { testerHtml } from "../tester/report.js";
import type { TesterReport } from "../tester/types.js";
import type { Tool, ToolContext, ToolOutput } from "./types.js";

/**
 * The AI tester as a tool tab: it tests what the product DOES, like a human tester. It explores
 * the site, writes its own test cases, does them in a real browser (uploads files, presses
 * Convert, downloads the result), opens the output and checks it (page count, order, blank
 * pages, size), re-runs every failure before reporting it, and reports each case with steps,
 * screenshots and the output file. Claude (ANTHROPIC_API_KEY) or a local Ollama model drives the
 * exploratory part and the first-time-visitor review; without one, GLV's built-in flows still run.
 */

/** Where the last AI test of each site is kept, to say what changed next time. */
function historyFile(outDir: string, startUrl: string): string {
  const u = new URL(startUrl);
  const key = createHash("sha1").update(`${u.host}${u.pathname}`).digest("hex").slice(0, 16);
  return path.join(outDir, "..", "..", "ai-tester", `${key}.json`);
}

export const aiTesterTool: Tool = {
  id: "ai-tester",
  name: "AI tester (tests like a human)",
  maker: "GLV Infotech (built in)",
  description:
    "Tests what the product actually does, like a human tester: explores the site, writes its own test cases, uploads files, clicks, downloads, opens the result and checks it (page count, order, blank pages, size), then reports pass or fail with steps, screenshots and the output file. Every failure is re-run before it is reported. Also reviews key pages like a first-time visitor.",
  checks: [
    "Explore: what the site does, what each page is, what can be tried on it",
    "Plan: test cases from built-in flows (upload, sign-in, forms, search, cart, cookie banner, chat, pop-ups) plus the AI's own",
    "Act: real uploads, clicks and downloads in a browser, with a screenshot after every step",
    "Verify: opens the output file (PDF pages, order, blank pages, real file type, size) and re-runs each failure up to 3 times",
    "Report: steps, expected vs actual, screenshot, output file, network log and a confidence level",
    "Exploratory agent: runs by default with its own goals, or the goals you give (\"try to break the sign-up form\")",
    "After signing in: search, filters, open a record, signed-out pages stay closed, each role's screens, forgot password",
    "Test copy: create, edit and delete a record, then clean up; emails and one-time codes in the test mailbox",
    "Your requirements, one per line, as tasks with expected results",
    "Form combinations, no connection, and a server error (made up in the browser)",
    "First-time-visitor review: purpose in 5 seconds, main button, menu, trust signals, broken or confusing layout (AI vision)",
    "Safe mode: never orders, pays, deletes or sends enquiries unless allowed",
  ],
  products: ["website", "ecommerce", "webapp", "saas", "crm"],
  category: "functional",
  safety: "safe",
  takes: "3 to 15 minutes",
  licence: "GLV's own",
  homepage: "https://playwright.dev",
  signedIn: "uses-login",
  options: [
    {
      id: "goals",
      label: "Goals for the exploratory agent (one per line)",
      kind: "text",
      multiline: true,
      maxLength: 1500,
      placeholder: "Try to break the sign-up form\nConvert 5 images to one PDF and check the order",
      hint: "Optional. Left empty, the tool makes its own goals from what it finds (the home page, the forms, the signed-in app) and explores them. With Claude (ANTHROPIC_API_KEY) or a local Ollama model (OLLAMA_URL) it follows the goals' words; without one, GLV's rules explore and report only what the browser proves.",
      choices: [],
      default: "",
    },
    {
      id: "explore",
      label: "Exploratory agent",
      choices: [
        { value: "on", label: "On (its own goals when none are given)" },
        { value: "off", label: "Off" },
      ],
      default: "on",
    },
    {
      id: "requirements",
      label: "Requirements to check (one per line)",
      kind: "text",
      multiline: true,
      maxLength: 4000,
      placeholder: 'The home page shows "Free PDF tools"\nSearch finds products by name\nStaff cannot open /admin\nForgot password sends a reset email',
      hint: "Optional. Each line becomes a task with its expected result. Put the exact words the page must show in quotes. A line about a feature (search, sign-in, upload, contact, roles...) is checked by that feature's tasks; anything else needs an AI model or a manual check.",
      choices: [],
      default: "",
    },
    {
      id: "testCopy",
      label: "This is a test copy",
      choices: [
        { value: "off", label: "No: a live site (nothing is created, changed or deleted)" },
        { value: "on", label: "Yes: a test server or a copy (create, edit and delete, then clean up)" },
      ],
      default: "off",
      hint: "On a test copy the tool adds a record, changes it, deletes it, sends forms, and checks emails and one-time codes in the test mailbox. Orders and payments are never done. Anything it could not remove is listed in the report.",
    },
    {
      id: "budget",
      label: "Steps per goal",
      choices: [
        { value: "10", label: "10 steps (quick)" },
        { value: "20", label: "20 steps" },
        { value: "40", label: "40 steps (thorough)" },
      ],
      default: "20",
    },
    {
      id: "pages",
      label: "Pages to explore",
      choices: [
        { value: "6", label: "6 pages" },
        { value: "12", label: "12 pages" },
        { value: "25", label: "25 pages" },
      ],
      default: "12",
    },
    {
      id: "send",
      label: "Forms",
      choices: [
        { value: "safe", label: "Safe mode: check forms, never send them (live sites)" },
        { value: "send", label: "Send forms too (test site or your own site only)" },
      ],
      default: "safe",
      hint: "Orders, payments and deletes are never done in either mode. Uploading test files to a converter is allowed.",
    },
    {
      id: "testEmail",
      label: "Test email for forms",
      kind: "text",
      maxLength: 200,
      placeholder: "forms-test@yourcompany.com",
      hint: "The owner's own test address. Spam filters often block made-up addresses, so a real one the owner reads gives a truer result.",
      choices: [],
      default: "",
    },
    {
      id: "review",
      label: "First-time-visitor review",
      choices: [
        { value: "on", label: "On (4 key pages, desktop and phone)" },
        { value: "off", label: "Off" },
      ],
      default: "on",
    },
  ],
  async ready() {
    return null;
  },
  async run(ctx: ToolContext): Promise<ToolOutput> {
    const brain = pickBrain();
    const hist = historyFile(ctx.outDir, ctx.startUrl);
    const previous = await readFile(hist, "utf8")
      .then((t) => JSON.parse(t) as TesterReport)
      .catch(() => undefined);
    const login = ctx.login?.kind === "web" ? { loginUrl: ctx.login.loginUrl, username: ctx.login.username, password: ctx.login.password, successText: ctx.login.successText } : undefined;
    // Round 7 (Lucky): "This is a test copy" on the tool, or the project is a test server.
    const testCopy = ctx.options.testCopy === "on" || Boolean(ctx.target.testServer);
    const { report, findings } = await runAiTester({
      startUrl: ctx.startUrl,
      urls: ctx.urls.slice(0, 40),
      brain,
      artifactsDir: ctx.outDir,
      workDir: path.join(ctx.workDir, "ai-tester"),
      log: ctx.log,
      signal: ctx.signal,
      maxPages: Number(ctx.options.pages ?? 12),
      budget: Number(ctx.options.budget ?? 20),
      // Round 9: the owner's test plan: its journeys and risks are goals when none are typed here.
      goals: ctx.options.goals?.trim() ? ctx.options.goals : planGoals(ctx.testPlan).join("\n"),
      ...(!ctx.options.goals?.trim() && planGoals(ctx.testPlan).length ? { goalsFromPlan: true } : {}),
      sendForms: ctx.options.send === "send",
      ...(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ctx.options.testEmail ?? "") ? { testEmail: ctx.options.testEmail } : {}),
      review: ctx.options.review !== "off",
      login,
      product: ctx.product,
      previous,
      // Round 7: the sign-in this test proved (never an old session), or a fresh one proved here.
      ...(ctx.storageState ? { storageState: ctx.storageState } : {}),
      ...(ctx.login?.kind === "web" ? { fullLogin: ctx.login } : {}),
      ...(ctx.roles?.length ? { roles: ctx.roles } : {}),
      ...(ctx.mailUrl ? { mailUrl: ctx.mailUrl } : {}),
      testCopy,
      // Round 9: the plan's requirements, plus any typed here.
      requirements: [ctx.options.requirements ?? "", ctx.testPlan?.requirements ?? ""].filter((t) => t.trim()).join("\n"),
      explore: ctx.options.explore !== "off",
    });
    await writeFile(path.join(ctx.outDir, "tool-ai-tester.json"), JSON.stringify(report));
    await writeFile(path.join(ctx.outDir, "tool-ai-tester.html"), testerHtml(report));
    await mkdir(path.dirname(hist), { recursive: true }).catch(() => {});
    await writeFile(hist, JSON.stringify(report)).catch(() => {});
    const n = (s: string) => report.cases.filter((c) => c.status === s).length;
    const { types, tasks } = proofOf(report);
    const key = report.cases.find((c) => c.kind === "upload-convert" && c.outputs.length);
    return {
      findings,
      tested: `Explored ${report.site.pages.length} page(s), ran ${report.cases.length} test case(s)`,
      checked: report.site.pages.map((p) => p.url),
      summary: [
        `What the site does: ${report.site.purpose}`,
        `${n("passed")} passed, ${n("failed")} failed, ${n("skipped") + n("blocked")} skipped`,
        `Brain: ${report.brain}`,
        ...(report.changes ? [`Since last time: ${report.changes.newFailures.length} new failure(s), ${report.changes.nowPassing.length} now passing`] : []),
        report.safeMode ? "Safe mode: no orders, payments, deletes or real enquiries" : report.testCopy ? "Test copy: records were created, changed and deleted, then cleaned up (never orders or payments)" : "Forms were sent (test or own site)",
        ...(report.signIn ? [report.signIn.ok ? `Signed in and checked${report.signIn.how ? ` (${report.signIn.how})` : ""}: ${report.signIn.pages ?? 0} signed-in page(s) tested` : `Sign-in failed: signed-in tasks not run (${report.signIn.error ?? "unknown reason"})`] : []),
        ...(report.goalsBy === "tool" ? ["The exploratory agent made its own goals (none were given)"] : report.goalsBy === "plan" ? ["The exploratory agent's goals came from the project's test plan (its journeys and risks)"] : []),
        ...(report.leftovers?.length ? [`Left on the test copy, clean up by hand: ${report.leftovers.join(" ")}`] : []),
      ],
      reports: [
        { file: "tool-ai-tester.html", label: "AI tester report (every case, step by step)" },
        { file: "tool-ai-tester.json", label: "AI tester results (JSON)" },
      ],
      images: [
        ...(key ? key.steps.filter((s) => s.screenshot).slice(-2).map((s) => ({ file: s.screenshot as string, label: `${key.title}: ${s.text}` })) : []),
        ...(key?.outputs[0]?.previews ?? []).slice(0, 3).map((p, i) => ({ file: p, label: `Output page ${i + 1}` })),
      ],
      types,
      tasks,
      table: {
        title: "Test cases",
        columns: ["Result", "Test case", "What happened", "Confidence"],
        rows: report.cases.map((c) => [c.status, c.title, c.actual.slice(0, 220), c.status === "failed" ? `${c.confidence} (failed ${c.failures} of ${c.tries})` : ""]),
      },
    };
  },
};
