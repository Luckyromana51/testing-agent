import type { Page } from "playwright";
import type { PageAgent, PageContext } from "../agents/types.js";
import { readOnly } from "../agents/web/guard.js";
import { closePopups } from "../agents/web/popups.js";
import { listen } from "../agents/web/signals.js";
import { toManual } from "../manual-checks.js";
import type { Finding, Severity } from "../types.js";

/*
 * Re-test before a High or Critical (Lucky, December 2026). The "I agree" box on
 * /contact?contact=chat was reported as covered, but the page opens its chat panel on purpose and
 * the box is fine once the panel is closed. So before a High or Critical from a layout check is
 * reported, the page is opened again in a fresh tab (its default state, nothing pressed by other
 * checks) and the check runs again, then once more after closing any pop-ups the way a person would.
 * Only a problem that is there both times is reported as found. One that is caused by a pop-up is
 * dropped; one that does not come back goes to "Needs manual check" (round 6: never a bug, never
 * in the score). Round 6 also re-tests the High and Critical of every page check, not only the
 * layout checks (with a fresh record of the browser's logs, for the checks that read them): a High
 * or Critical needs a second confirmation by a different method.
 */

/** What a kept finding says about its second confirmation. */
export const RECHECK_CONFIRMED = "Seen again on a fresh copy of the page (a new tab, nothing pressed) and after closing pop-ups";

export type Verdict = "keep" | "drop" | "manual";

/** Checks that confirm with their own second method: speed is measured again alone, 3 times (recheckSpeed). */
const OWN_SECOND_METHOD = new Set(["web.speed"]);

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

/**
 * Applies a verdict to a finding. Returns false when the finding is to be dropped. A finding not seen
 * again goes to "Needs manual check": it keeps its severity as what it would be if a person confirms it.
 */
export function applyVerdict(f: Finding, v: Verdict, tries: number): boolean {
  if (v === "drop") return false;
  if (v === "keep") {
    f.reproduced = { tries, failed: tries };
    f.confidence = "high";
    f.confirmedBy = RECHECK_CONFIRMED;
    if (!/Tested again on a fresh copy/.test(f.detail)) f.detail += " Tested again on a fresh copy of the page and after closing pop-ups: still there.";
    return true;
  }
  f.confidence = "low";
  f.reproduced = { tries, failed: 1 };
  toManual(f, "not-confirmed", "Seen once, but not when the page was opened again in a fresh tab or after closing pop-ups, so it is not counted as a bug.");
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
 * after closing pop-ups. Changes `found` in place (drops, or marks for "Needs manual check").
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
  // Every page check's High and Critical (round 6), not only the layout checks marked `recheck`.
  for (const agent of args.agents.filter((a) => a.recheck || !OWN_SECOND_METHOD.has(a.id))) {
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
      // Its own record of errors and requests (checks that read the browser's logs, like JavaScript
      // errors, read the fresh page's, not the first visit's).
      const signals = listen(fresh);
      const size = args.page.viewportSize();
      if (size) await fresh.setViewportSize(size);
      await fresh.goto(args.url, { waitUntil: "load", timeout: 45_000 });
      await args.prepare(fresh);
      const first = await agent.run({ ...args.ctx(), page: fresh, signals });
      const popups = await closePopups(fresh).catch(() => ({ open: 0, left: 0 }));
      const second = popups.open ? await agent.run({ ...args.ctx(), page: fresh, signals }) : first;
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
      // Could not open the page again: no second confirmation, so a person checks it.
      for (const f of todo) {
        f.confidence = "low";
        toManual(f, "not-confirmed", "The page could not be opened again to confirm it with a second check, so it is not counted as a bug.");
      }
      args.log?.(`Re-test of ${agent.name} on ${args.url} skipped: ${(e as Error).message.split("\n")[0]}`);
    } finally {
      await guard?.off().catch(() => {});
      await fresh?.close().catch(() => {});
    }
  }
  for (let i = found.length - 1; i >= 0; i--) if (drop.has(found[i])) found.splice(i, 1);
}
