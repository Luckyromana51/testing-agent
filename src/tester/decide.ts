import { z } from "zod";
import type { Brain } from "./llm.js";

/*
 * Round 9 (Lucky: "goal-based exploration and your own screenshot judge (rules first, a model later)
 * behind one decide() function").
 *
 * decide() says whether a goal was met from what the screen shows at the end. GLV's rules go first:
 * an error page, a blank screen, a spinner that never stops, the exact words the goal asks for. Only
 * when the rules cannot tell, and an AI model that can see pictures is set up, the model looks at the
 * screenshot. A model's "failed" is never a bug by itself: it goes to "Needs manual check" unless the
 * browser proves it too (see index.ts).
 */

/** What the screen shows, read in the page. */
export interface Screen {
  url: string;
  title: string;
  heading: string;
  /** The visible text, cut to 4000 characters. */
  text: string;
  /** How many elements are visible. */
  shown: number;
  /** A loading spinner or "Loading..." still on the screen (its words or class), if any. */
  spinner?: string;
  /** The page's own HTTP status (0 when the browser does not say). */
  status: number;
}

/** Reads the screen (run with page.evaluate). */
export const SCREEN_JS = `(function () {
  function shown(el) { var r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; var s = getComputedStyle(el); return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05; }
  var all = document.body ? document.body.querySelectorAll("*") : [];
  var n = 0;
  for (var i = 0; i < all.length && i < 5000; i++) if (shown(all[i])) n++;
  var h = document.querySelector("h1") || document.querySelector("h2");
  var spin = "";
  var cand = document.querySelectorAll('[aria-busy="true"], [role="progressbar"], .spinner, .loader, .loading, [class*="spinner"], [class*="loader"], [class*="skeleton"]');
  for (var j = 0; j < cand.length && !spin; j++) {
    var el = cand[j];
    if (!shown(el)) continue;
    var r = el.getBoundingClientRect();
    if (r.width > window.innerWidth * 0.95 && r.height > window.innerHeight * 0.95 && (el.innerText || "").trim().length > 200) continue;
    spin = ((el.getAttribute("aria-label") || el.innerText || "").trim().slice(0, 60)) || (typeof el.className === "string" ? el.className.split(/\\s+/).filter(function (c) { return /spin|load|skeleton|progress|busy/i.test(c); })[0] : "") || el.getAttribute("role") || "a spinner";
  }
  if (!spin) {
    var t = (document.body ? document.body.innerText : "").trim();
    if (/^(loading|please wait|one moment)[.…\\s]*$/i.test(t)) spin = t.slice(0, 40);
  }
  var nav = (performance.getEntriesByType("navigation")[0] || {});
  return {
    url: location.href,
    title: document.title || "",
    heading: h ? (h.innerText || "").trim().slice(0, 160) : "",
    text: (document.body ? document.body.innerText : "").replace(/\\s+/g, " ").trim().slice(0, 4000),
    shown: n,
    spinner: spin || undefined,
    status: nav.responseStatus || 0
  };
})()`;

/** What decide() is told. */
export interface DecideInput {
  goal: string;
  expected?: string;
  screen?: Screen;
  /** What the explorer or the task's own steps said. */
  said?: "passed" | "failed" | "unfinished";
}

export interface Decision {
  verdict: "passed" | "failed" | "blocked" | "undecided";
  why: string;
  by: "rules" | "model";
}

const ERROR_SCREEN = /^(4\d\d|5\d\d)\b|\bpage not found\b|\b404\b.*not found|internal server error|\bapplication error\b|something went wrong|this page (isn.t|is not) working|bad gateway|service (temporarily )?unavailable|an error occurred|access denied|forbidden/i;

/**
 * The screenshot judge's rules: an error page, a blank screen, or a spinner that never stopped.
 * An error page counts as failed only when the page's own HTTP status says so too (a second
 * method); with a 200 it is a "Needs manual check" (a page that only says it is an error). Pure.
 */
export function screenJudge(s: Screen): Decision | undefined {
  if (ERROR_SCREEN.test(s.heading) || ERROR_SCREEN.test(s.title)) {
    if (s.status >= 400) return { verdict: "failed", why: `The screen shows an error page ("${(s.heading || s.title).slice(0, 100)}"), and the server's own answer was HTTP ${s.status}.`, by: "rules" };
    return { verdict: "blocked", why: `Needs manual check: the screen says "${(s.heading || s.title).slice(0, 100)}", but the server answered HTTP ${s.status || "200"}. Check by hand whether this is a real error page.`, by: "rules" };
  }
  if (s.text.length < 15 && s.shown < 6) return { verdict: "blocked", why: `Needs manual check: the screen was blank at the end (${s.shown} visible element${s.shown === 1 ? "" : "s"}, ${s.text.length ? `only "${s.text}"` : "no text"}) on ${s.url}.`, by: "rules" };
  if (s.spinner) return { verdict: "blocked", why: `Needs manual check: the screen was still loading at the end (${s.spinner}), after waiting. Check by hand that it finishes.`, by: "rules" };
  return undefined;
}

/** The exact words a goal or expected result asks for (in quotes). Pure. */
export function quotedWords(...texts: (string | undefined)[]): string[] {
  return [...new Set(texts.flatMap((t) => [...(t ?? "").matchAll(/["“]([^"”]{2,80})["”]/g)].map((m) => m[1].trim())))];
}

/** GLV's rules: the screen first, then the goal's quoted words, then what the steps said. Pure. */
export function decideByRules(i: DecideInput): Decision {
  if (i.screen) {
    const s = screenJudge(i.screen);
    if (s) return s;
    const words = quotedWords(i.goal, i.expected);
    if (words.length) {
      const text = i.screen.text.toLowerCase();
      const missing = words.filter((w) => !text.includes(w.toLowerCase()));
      if (!missing.length) return { verdict: "passed", why: `The screen shows ${words.map((w) => `"${w}"`).join(" and ")}.`, by: "rules" };
      return { verdict: "failed", why: `The screen does not show ${missing.map((w) => `"${w}"`).join(" or ")} (on ${i.screen.url}).`, by: "rules" };
    }
  }
  if (i.said === "failed") return { verdict: "failed", why: "The steps could not do the goal.", by: "rules" };
  if (i.said === "passed") return { verdict: "passed", why: "Every step worked and the screen shows no error.", by: "rules" };
  return { verdict: "undecided", why: "", by: "rules" };
}

const Judgement = z.object({
  verdict: z.enum(["passed", "failed", "unsure"]).describe("passed: the screenshot shows the goal was met; failed: it clearly shows it was not; unsure: you cannot tell from the picture."),
  why: z.string().describe("One plain sentence about what the screenshot shows."),
});

/**
 * The one place a goal is judged: rules first, then (only when the rules cannot tell, and a model
 * that can see pictures is set up) the model looks at the final screenshot.
 */
export async function decide(i: DecideInput, o: { brain?: Brain; shot?: Buffer } = {}): Promise<Decision> {
  const rules = decideByRules(i);
  // The rules decide when they can; a plain "passed" from the steps is still worth a look by a model.
  if (rules.verdict !== "undecided" && !(rules.verdict === "passed" && !i.screen)) return rules;
  if (!o.brain || o.brain.kind === "rules" || !o.brain.vision || !o.shot) return rules;
  try {
    const j = await o.brain.ask(
      Judgement,
      `Goal: ${i.goal}\n${i.expected ? `Expected: ${i.expected}\n` : ""}Here is the screen at the end of the test${i.screen ? ` (${i.screen.url}, "${i.screen.title}")` : ""}. Did it meet the goal? Answer only from what the picture shows; say unsure if it cannot be told.`,
      [{ data: o.shot, type: "image/jpeg" }],
      { maxTokens: 400 },
    );
    if (j.verdict === "unsure") return { verdict: "blocked", why: `Needs manual check: the AI model could not tell from the screenshot (${j.why}).`, by: "model" };
    return { verdict: j.verdict, why: j.why, by: "model" };
  } catch {
    return rules;
  }
}
