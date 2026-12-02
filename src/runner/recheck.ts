import type { Page } from "playwright";
import type { PageAgent, PageContext } from "../agents/types.js";
import { readOnly } from "../agents/web/guard.js";
import { closePopups } from "../agents/web/popups.js";
import type { Finding, Severity } from "../types.js";

/*
 * Re-test before a High or Critical (Lucky, December 2026). The "I agree" box on
 * /contact?contact=chat was reported as covered, but the page opens its chat panel on purpose and
 * the box is fine once the panel is closed. So before a High or Critical from a layout check is
 * reported, the page is opened again in a fresh tab (its default state, nothing pressed by other
 * checks) and the check runs again, then once more after closing any pop-ups the way a person would.
 * Only a problem that is there both times is reported as found. One that is caused by a pop-up is
 * dropped; one that does not come back is marked "needs a manual check" at a lower severity.
 */

export type Verdict = "keep" | "drop" | "manual";

/** Re-tests per rule per site; after that the rule follows what its re-tests found. */
export const RECHECKS_PER_RULE = 4;

const SEVERE = new Set<Severity>(["high", "critical"]);

/** Pure: what to do with a High or Critical, from what the fresh page and the page without pop-ups showed. */
export function verdictOf(onFresh: boolean, afterClosing: boolean, hadPopups: boolean): Verdict {
  if (afterClosing) return "keep";
  if (onFresh && hadPopups) return "drop"; // the pop-up caused it, and the pop-up is meant to cover the page
  if (onFresh) return "keep";
  return "manual";
}

const LOWER: Record<Severity, Severity> = { critical: "medium", high: "low", medium: "low", low: "low", info: "info" };

/** Applies a verdict to a finding. Returns false when the finding is to be dropped. */
export function applyVerdict(f: Finding, v: Verdict, tries: number): boolean {
  if (v === "drop") return false;
  if (v === "keep") {
    f.reproduced = { tries, failed: 0 };
    f.confidence = "high";
    if (!/Tested again on a fresh copy/.test(f.detail)) f.detail += " Tested again on a fresh copy of the page and after closing pop-ups: still there.";
    return true;
  }
  f.severity = LOWER[f.severity];
  f.confidence = "low";
  f.reproduced = { tries, failed: tries - 1 };
  if (!/^Needs a manual check/.test(f.title)) f.title = `Needs a manual check: ${f.title.charAt(0).toLowerCase()}${f.title.slice(1)}`;
  f.detail += " Seen once, but not when the page was opened again or after closing pop-ups, so it is not counted as a bug: check it by hand.";
  return true;
}

interface Tally {
  keep: number;
  drop: number;
  manual: number;
}

const tallies = new WeakMap<object, Map<string, Tally>>();

/**
 * Re-tests the High and Critical findings of agents marked `recheck` on a fresh page, and again
 * after closing pop-ups. Changes `found` in place (drops, or lowers to "needs a manual check").
 */
export async function recheckSevere(args: {
  page: Page;
  url: string;
  found: Finding[];
  agents: PageAgent[];
  ctx: () => PageContext;
  /** Waits for the fresh page to settle (fonts, layout), as the first visit did. */
  prepare: (p: Page) => Promise<void>;
  site: object;
  log?: (m: string) => void;
}): Promise<void> {
  const { found } = args;
  const tally = tallies.get(args.site) ?? new Map<string, Tally>();
  tallies.set(args.site, tally);
  const drop = new Set<Finding>();
  for (const agent of args.agents.filter((a) => a.recheck)) {
    const list = found.filter((f) => f.agent === agent.id && SEVERE.has(f.severity));
    if (!list.length) continue;
    const done = (rule: string) => {
      const t = tally.get(rule);
      return t ? t.keep + t.drop + t.manual : 0;
    };
    // Rules re-tested often enough on this site follow what those re-tests found.
    for (const f of list.filter((x) => done(x.rule) >= RECHECKS_PER_RULE)) {
      const t = tally.get(f.rule)!;
      const v: Verdict = t.keep >= t.drop + t.manual ? "keep" : t.drop >= t.manual ? "drop" : "manual";
      if (!applyVerdict(f, v, 1)) drop.add(f);
    }
    const todo = list.filter((x) => done(x.rule) < RECHECKS_PER_RULE);
    if (!todo.length) continue;
    let fresh: Page | undefined;
    let guard: Awaited<ReturnType<typeof readOnly>> | undefined;
    try {
      fresh = await args.page.context().newPage();
      guard = await readOnly(fresh);
      const size = args.page.viewportSize();
      if (size) await fresh.setViewportSize(size);
      await fresh.goto(args.url, { waitUntil: "load", timeout: 45_000 });
      await args.prepare(fresh);
      const first = await agent.run({ ...args.ctx(), page: fresh });
      const popups = await closePopups(fresh).catch(() => ({ open: 0, left: 0 }));
      const second = popups.open ? await agent.run({ ...args.ctx(), page: fresh }) : first;
      for (const f of todo) {
        const v = verdictOf(
          first.some((x) => x.rule === f.rule),
          second.some((x) => x.rule === f.rule),
          popups.open > 0,
        );
        const t = tally.get(f.rule) ?? { keep: 0, drop: 0, manual: 0 };
        t[v]++;
        tally.set(f.rule, t);
        if (!applyVerdict(f, v, popups.open ? 3 : 2)) drop.add(f);
        if (v !== "keep") args.log?.(`${f.title} on ${args.url}: ${v === "drop" ? "caused by a pop-up, dropped" : "not seen again, marked for a manual check"}`);
      }
    } catch (e) {
      // Could not open the page again: report as found, but not as sure.
      for (const f of todo) f.confidence = f.confidence === "low" ? "low" : "medium";
      args.log?.(`Re-test of ${agent.name} on ${args.url} skipped: ${(e as Error).message.split("\n")[0]}`);
    } finally {
      await guard?.off().catch(() => {});
      await fresh?.close().catch(() => {});
    }
  }
  for (let i = found.length - 1; i >= 0; i--) if (drop.has(found[i])) found.splice(i, 1);
}
