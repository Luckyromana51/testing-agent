import path from "node:path";
import type { Browser, BrowserContextOptions } from "playwright";
import { z } from "zod";
import { registrableDomain } from "../agents/web/domain.js";
import { isOwnBlock } from "../infra-noise.js";
import type { Severity } from "../types.js";
import type { Brain } from "./llm.js";
import { SCREEN_JS, type Screen } from "./decide.js";
import { checkOutput } from "./outputs.js";
import { guard, NEVER_CLICK, type WriteMode } from "./safety.js";
import { getReady, MESSAGES_JS } from "./tool-steps.js";
import type { FileSet } from "./testfiles.js";
import type { Action, OutputCheck, StepRecord } from "./types.js";

/*
 * The exploratory tester: given a goal ("try to break the sign-up form") and a step budget, the
 * AI model looks at the page (its buttons and fields, the text, a screenshot), picks the next
 * thing to do, sees what happened, and carries on like a curious tester. Every step it takes is
 * written down as a plain step, so a bug it finds can be replayed to make sure it is real.
 */

export const EXPLORE_ELEMENTS_JS = `(function () {
  function shown(el) { var r = el.getBoundingClientRect(); var s = getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none"; }
  function name(el) {
    var l = el.getAttribute("aria-label") || "";
    if (!l && el.id) { var f = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (f) l = f.innerText; }
    if (!l && el.closest("label")) l = el.closest("label").innerText;
    if (!l) l = el.innerText || el.value || el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("name") || el.getAttribute("alt") || "";
    return l.replace(/\\s+/g, " ").trim().slice(0, 70);
  }
  var els = document.querySelectorAll("a[href], button, input, select, textarea, [role=button], [role=link], [role=tab], [role=menuitem], [contenteditable=true], summary, label[for]");
  var out = [], n = 0;
  for (var i = 0; i < els.length && out.length < 120; i++) {
    var el = els[i];
    var type = (el.getAttribute("type") || "").toLowerCase();
    if (type === "hidden") continue;
    if (!shown(el) && type !== "file") continue;
    el.setAttribute("data-glv-x", String(n));
    out.push({ n: n, tag: el.tagName.toLowerCase(), type: type, name: name(el), href: el.tagName === "A" ? (el.getAttribute("href") || "").slice(0, 80) : "", disabled: !!el.disabled, multiple: !!el.multiple });
    n++;
  }
  return { elements: out, text: (document.body ? document.body.innerText : "").replace(/\\s+/g, " ").slice(0, 1800) };
})()`;

interface Element {
  n: number;
  tag: string;
  type: string;
  name: string;
  href: string;
  disabled: boolean;
  /** A file box that takes several files. */
  multiple?: boolean;
}

const Step = z.object({
  thought: z.string().describe("What you see and why you pick the next action, in one or two plain sentences."),
  action: z.object({
    type: z.enum(["click", "fill", "select", "upload", "press", "scroll", "back", "download", "done"]),
    element: z.number().nullable().describe("The element number to act on, or null."),
    value: z.string().nullable().describe("Text to type, option to choose, or key to press (Enter, Escape, Tab)."),
    files: z.enum(["good", "several", "wrong"]).nullable().describe("For upload: one good test file, several good ones, or a wrong-type file."),
  }),
  bug: z
    .object({
      title: z.string().describe("Short name of the problem a user would notice."),
      severity: z.enum(["critical", "high", "medium", "low"]),
      expected: z.string(),
      actual: z.string(),
    })
    .nullable()
    .describe("A real problem you just saw on the page, with proof on the screen; null if none. Never guess."),
  verdict: z.enum(["continue", "passed", "failed"]).describe("continue while there is more to try; passed when the goal works; failed when it does not."),
});

export interface ExploreResult {
  steps: StepRecord[];
  /** The steps as plain actions, to replay a bug. */
  actions: Action[];
  bugs: { title: string; severity: Severity; expected: string; actual: string; step: number }[];
  verdict: "passed" | "failed" | "unfinished";
  outputs: OutputCheck[];
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  stopped: string[];
  /** Round 8: the AI model did not answer, so GLV's rules explored instead (why). */
  brainError?: string;
  /** Round 8: what the page said at the end (alerts, error and status text), and the network log (HAR). */
  messages?: string[];
  har?: string;
  /** Round 9: the screen at the end, for decide() (the screenshot judge). */
  screen?: Screen;
}

export interface ExploreGoalOptions {
  browser: Browser;
  brain: Brain;
  url: string;
  goal: string;
  budget: number;
  files?: FileSet;
  artifactsDir: string;
  id: string;
  mode: WriteMode;
  log: (m: string) => void;
  signal?: AbortSignal;
  /** Round 7: explore signed in (the browser state of the sign-in proven in this test). */
  storageState?: unknown;
}

type StepChoice = z.infer<typeof Step>;

/** Words on things the rules explorer never presses: they sign out, delete, pay, order or contact people. */
const MONKEY_NEVER = /log ?out|sign ?out|log off|delete|remove|destroy|cancel|unsubscribe|deactivate|disable|archive|reset|clear all|empty|pay|buy|order|checkout|purchase|donate|book now|call|whatsapp|mailto:|tel:|javascript:|print|download/i;
/** Odd but harmless things a curious tester types. */
const EDGE_VALUES = ["", "A very long entry ".repeat(20).trim(), "<b>GLV</b> ' \" % & ; --", "😀 परीक्षण テスト", "-1", "not-an-email"];

/**
 * Round 7 (Lucky): the exploratory agent runs without an AI model too. GLV's rules explore like a
 * curious tester: fill every field with odd values, press the buttons, open the site's own links,
 * and never sign out, delete, pay or order. A bug is only what the browser itself proves: a
 * JavaScript error after pressing something, or a server error (5xx). Each one is replayed.
 */
export function monkeyStep(elements: Element[], tried: Set<string>, onSite: (href: string) => boolean): StepChoice {
  const key = (e: Element) => `${e.tag}|${e.type}|${e.name}|${e.href}`;
  const fresh = elements.filter((e) => !e.disabled && !tried.has(key(e)) && !MONKEY_NEVER.test(`${e.name} ${e.href}`));
  const pick = (e: Element, type: StepChoice["action"]["type"], value: string | null, thought: string): StepChoice => {
    tried.add(key(e));
    return { thought, action: { type, element: e.n, value, files: type === "upload" ? (e.multiple ? "several" : "good") : null }, bug: null, verdict: "continue" };
  };
  const field = fresh.find((e) => (e.tag === "input" && /^(|text|email|search|tel|url|number|password)$/.test(e.type)) || e.tag === "textarea");
  if (field) {
    const v = field.type === "email" ? "not-an-email" : field.type === "number" ? "-1" : field.type === "password" ? "x" : EDGE_VALUES[tried.size % EDGE_VALUES.length];
    return pick(field, "fill", v, `An empty field "${field.name || field.type}": type something odd into it, the way a curious visitor might.`);
  }
  const file = fresh.find((e) => e.tag === "input" && e.type === "file");
  if (file) return pick(file, "upload", null, file.multiple ? "A file box that takes several files: give it the test files, in order." : "A file box: give it a test file.");
  const button = fresh.find((e) => e.tag === "button" || (e.tag === "input" && /^(submit|button)$/.test(e.type)) || (e.tag !== "a" && !e.href && e.name));
  if (button) return pick(button, "click", null, `Press "${button.name || button.tag}" and see what happens.`);
  const link = fresh.find((e) => e.tag === "a" && e.href && onSite(e.href));
  if (link) return pick(link, "click", null, `Open "${link.name || link.href}" on the same site.`);
  return { thought: "Everything on this screen has been tried.", action: { type: "done", element: null, value: null, files: null }, bug: null, verdict: "passed" };
}

/** One AI-led exploratory session towards a goal. */
export async function exploreGoal(o: ExploreGoalOptions): Promise<ExploreResult> {
  const r: ExploreResult = { steps: [], actions: [{ do: "open", url: o.url }], bugs: [], verdict: "unfinished", outputs: [], consoleErrors: [], pageErrors: [], failedRequests: [], stopped: [] };
  const har = `tool-ai-tester-${o.id}.har`;
  const context = await o.browser.newContext({ viewport: { width: 1366, height: 900 }, acceptDownloads: true, recordHar: { path: path.join(o.artifactsDir, har), content: "omit" }, ...(o.storageState ? { storageState: o.storageState as BrowserContextOptions["storageState"] } : {}) });
  const g = await guard(context, o.mode);
  r.stopped = g.stopped;
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && r.consoleErrors.length < 30 && !isOwnBlock(m.text()) && r.consoleErrors.push(m.text().slice(0, 300)));
  page.on("pageerror", (e) => r.pageErrors.length < 20 && r.pageErrors.push(e.message.slice(0, 300)));
  context.on("response", (res) => res.status() >= 500 && r.failedRequests.length < 30 && r.failedRequests.push(`${res.status()} ${res.request().method()} ${res.url().slice(0, 200)}`));
  const site = registrableDomain(new URL(o.url).hostname);
  const history: string[] = [];
  const tried = new Set<string>();
  const onSite = (href: string) => {
    try {
      const u = new URL(href, page.url());
      return /^https?:$/.test(u.protocol) && registrableDomain(u.hostname) === site && !/\.(pdf|zip|jpe?g|png|gif|webp|svg|mp4|mp3|docx?|xlsx?)(\?|$)/i.test(u.pathname);
    } catch {
      return false;
    }
  };
  try {
    await page.goto(o.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    for (let n = 1; n <= o.budget; n++) {
      o.signal?.throwIfAborted();
      // Stay on the client's site: a link to another site is noted, then the tester comes back.
      if (registrableDomain(new URL(page.url()).hostname) !== site && !page.url().startsWith("about:")) {
        history.push(`(left the site to ${page.url()}, came back)`);
        await page.goBack().catch(() => page.goto(o.url));
      }
      const seen = (await page.evaluate(EXPLORE_ELEMENTS_JS).catch(() => ({ elements: [], text: "" }))) as { elements: Element[]; text: string };
      // Round 8 (Lucky: "3 passed tasks but 0 steps"): when the AI model does not answer, GLV's
      // rules carry on exploring, so the goal is really tried, and the report says so.
      const rules = o.brain.kind === "rules" || Boolean(r.brainError);
      const shot = rules ? undefined : await page.screenshot({ type: "jpeg", quality: 55 }).catch(() => undefined);
      const prompt = `Goal: ${o.goal}
You are on ${page.url()} ("${await page.title().catch(() => "")}"). Step ${n} of ${o.budget}.
What you did so far:
${history.slice(-12).join("\n") || "(nothing yet)"}
Errors the browser saw: ${[...r.pageErrors, ...r.failedRequests].slice(-4).join(" | ") || "none"}

Elements on the page (number: tag type "name" href):
${seen.elements.map((e) => `${e.n}: ${e.tag}${e.type ? ` ${e.type}` : ""} "${e.name}"${e.href ? ` -> ${e.href}` : ""}${e.disabled ? " (disabled)" : ""}`).join("\n")}

Page text: ${seen.text}

Test files you can upload: "good" (one ${o.files?.family ?? "picture"}), "several" (${o.files?.good.length ?? 3} in a known order), "wrong" (a text file with the wrong name).
Pick ONE next action. Report a bug only when the screen proves it. A button marked (disabled) is not a bug: it waits for something to be chosen first (a page, a file, an option), so choose that before pressing it. Stay on this site. Never pay, place an order, delete, or contact real people.`;
      let step: z.infer<typeof Step>;
      try {
        step = rules ? monkeyStep(seen.elements, tried, onSite) : await o.brain.ask(Step, prompt, shot && o.brain.vision ? [{ data: shot, type: "image/jpeg" }] : undefined, { maxTokens: 3000 });
      } catch (e) {
        if (rules) {
          o.log(`Explorer stopped: ${(e as Error).message}`);
          break;
        }
        r.brainError = (e as Error).message.split("\n")[0].slice(0, 160);
        o.log(`Explorer: the AI model did not answer (${r.brainError}); GLV's rules explore instead`);
        step = monkeyStep(seen.elements, tried, onSite);
      }
      const t0 = Date.now();
      const errorsBefore = r.pageErrors.length;
      const fivesBefore = r.failedRequests.length;
      const urlBefore = page.url();
      const el = step.action.element !== null ? seen.elements.find((e) => e.n === step.action.element) : undefined;
      const loc = el ? page.locator(`[data-glv-x="${el.n}"]`).first() : undefined;
      const rec: StepRecord = { n, text: "", ok: true, ms: 0, thought: step.thought };
      try {
        switch (step.action.type) {
          case "click":
            if (!loc || !el) throw new Error("No element chosen");
            if (NEVER_CLICK.test(el.name)) throw new Error(`Not clicked in safe mode: "${el.name}"`);
            rec.text = `Click "${el.name || el.tag}"`;
            // Like a person: a greyed-out button is not pressed (Remove pages needs a page chosen first).
            if (el.disabled || !(await loc.isEnabled({ timeout: 2000 }).catch(() => true))) {
              // Round 8: like a person, read the page's hint and do it ("Select at least one page").
              const ready = await getReady(page, { maxMs: 8000, after: "looking at the page" }).catch(() => undefined);
              if (!ready || !(await loc.isEnabled({ timeout: 2000 }).catch(() => false))) throw new Error(`"${el.name || el.tag}" is disabled until something is chosen first: choose it (a page, a file, an option), then press the button`);
              rec.text += " (after doing what the page's hint asked)";
            }
            await loc.click({ timeout: 10_000 });
            r.actions.push({ do: "click", target: el.name || `[data-glv-x="${el.n}"]` });
            break;
          case "fill":
            if (!loc || !el) throw new Error("No field chosen");
            rec.text = `Type "${step.action.value ?? ""}" into "${el.name || el.type}"`;
            await loc.fill(step.action.value ?? "", { timeout: 10_000 });
            r.actions.push({ do: "fill", target: el.name || `[data-glv-x="${el.n}"]`, value: step.action.value ?? "" });
            break;
          case "select":
            if (!loc || !el) throw new Error("No list chosen");
            rec.text = `Choose "${step.action.value}" in "${el.name}"`;
            await loc.selectOption({ label: step.action.value ?? "" }, { timeout: 10_000 }).catch(() => loc.selectOption(step.action.value ?? "", { timeout: 10_000 }));
            r.actions.push({ do: "select", target: el.name, value: step.action.value ?? "" });
            break;
          case "upload": {
            const set = o.files;
            if (!set) throw new Error("No test files for this page");
            const files = step.action.files === "wrong" ? [set.wrong.path] : step.action.files === "several" ? set.good.map((f) => f.path) : [set.good[0].path];
            rec.text = `Upload ${files.map((f) => path.basename(f)).join(", ")}`;
            const input = page.locator("input[type=file]").first();
            await input.setInputFiles(files, { timeout: 10_000 });
            r.actions.push({ do: "upload", target: "input[type=file]", files });
            // Round 8: wait like a person until the tool has read the file (its button turns on).
            const ready = await getReady(page, { maxMs: 20_000, after: "the file was added" }).catch(() => undefined);
            if (ready?.kind === "button") rec.text += `; waited until "${ready.text}" turned on`;
            break;
          }
          case "press":
            rec.text = `Press ${step.action.value ?? "Enter"}`;
            await page.keyboard.press(step.action.value ?? "Enter");
            r.actions.push({ do: "press", key: step.action.value ?? "Enter" });
            break;
          case "scroll":
            rec.text = "Scroll down";
            await page.mouse.wheel(0, 700);
            break;
          case "back":
            rec.text = "Go back";
            await page.goBack({ timeout: 15_000 });
            break;
          case "download": {
            rec.text = `Click "${el?.name ?? "download"}" and save the file`;
            const dl = page.waitForEvent("download", { timeout: 60_000 });
            if (loc) await loc.click({ timeout: 10_000 });
            const d = await dl;
            const file = path.join(o.artifactsDir, `tool-ai-tester-${o.id}-out${r.outputs.length + 1}${path.extname(d.suggestedFilename()).replace(/[^.\w]/g, "")}`);
            await d.saveAs(file);
            const check = await checkOutput(file, {}, o.artifactsDir, `tool-ai-tester-${o.id}-out${r.outputs.length + 1}`);
            check.name = d.suggestedFilename();
            r.outputs.push(check);
            r.actions.push({ do: "download", target: el?.name ?? "" });
            break;
          }
          case "done":
            rec.text = "Finished";
            break;
        }
        await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
      } catch (e) {
        rec.ok = false;
        rec.error = (e as Error).message.split("\n")[0].slice(0, 200);
        rec.text ||= `${step.action.type} ${el?.name ?? ""}`.trim();
      }
      rec.ms = Date.now() - t0;
      rec.url = page.url();
      const name = `tool-ai-tester-${o.id}-s${n}.jpg`;
      await page.screenshot({ path: path.join(o.artifactsDir, name), type: "jpeg", quality: 60 }).catch(() => {});
      rec.screenshot = name;
      r.steps.push(rec);
      history.push(`${n}. ${rec.text}${rec.ok ? "" : ` (failed: ${rec.error})`} -> now on ${page.url()}`);
      // A bug "seen" on a press of a disabled button is the tester's own order of steps, not a bug.
      if (step.bug && !/is disabled until/.test(rec.error ?? "")) r.bugs.push({ ...step.bug, step: n });
      // The rules explorer reports only what the browser proves: a server error (5xx), or a
      // JavaScript error after pressing or typing on the same page (not one a new page loads with:
      // the page checks report those).
      if (rules && rec.ok) {
        const five = r.failedRequests.slice(fivesBefore)[0];
        const samePage = page.url().split("#")[0] === urlBefore.split("#")[0];
        const err = samePage && step.action.type !== "click" ? r.pageErrors.slice(errorsBefore)[0] : samePage ? r.pageErrors.slice(errorsBefore)[0] : undefined;
        if (five) r.bugs.push({ title: `The server failed after: ${rec.text}`, severity: "high", expected: "Every call the page makes succeeds, whatever a visitor types or presses.", actual: `The server answered ${five}`, step: n });
        else if (err) r.bugs.push({ title: `A JavaScript error after: ${rec.text}`, severity: "medium", expected: "The page keeps working, whatever a visitor types or presses.", actual: `The browser's error log: ${err.slice(0, 200)}`, step: n });
      }
      if (step.verdict !== "continue" || step.action.type === "done") {
        r.verdict = step.verdict === "continue" ? "passed" : step.verdict;
        break;
      }
      await page.waitForTimeout(400);
    }
  } catch (e) {
    r.steps.push({ n: r.steps.length + 1, text: `Open ${o.url}`, ok: false, ms: 0, error: (e as Error).message.split("\n")[0] });
  } finally {
    // Round 9: the screen at the end, for the screenshot judge. A spinner gets up to 6 s to finish first.
    for (let k = 0; k < 4; k++) {
      r.screen = ((await page.evaluate(SCREEN_JS).catch(() => undefined)) as Screen | undefined) ?? r.screen;
      if (!r.screen?.spinner) break;
      await page.waitForTimeout(2000).catch(() => {});
    }
    r.messages = ((await page.evaluate(MESSAGES_JS).catch(() => [])) as string[]).slice(0, 8);
    await context.close().catch(() => {});
    r.har = har;
  }
  return r;
}
