import { chromium, firefox, webkit, type Browser, type BrowserContext, type Page } from "playwright";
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
export function applyVerdict(f: Finding, v: Verdict, tries: number, pending?: PendingSevere): boolean {
  if (v === "drop") return false;
  if (v === "keep" && pending) {
    // Round 7 (Lucky): seen on a fresh copy, but a High or Critical needs 3 repeats on its own and a
    // different method: that is done once every page is tested (confirmAlone). Until then it has no
    // second confirmation, so it goes to "Needs manual check" if the confirmation cannot run.
    f.reproduced = { tries: 1, failed: 1 };
    f.confidence = "medium";
    queueOf(pending.site).push({ ...pending, f });
    return true;
  }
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

/** A High or Critical seen on a fresh copy, waiting for its 3 repeats alone and a different method. */
export interface PendingSevere {
  f: Finding;
  agent: PageAgent;
  url: string;
  ctx: () => PageContext;
  prepare: (p: Page) => Promise<void>;
  viewport: { width: number; height: number } | null;
  site: object;
}

const queues = new WeakMap<object, PendingSevere[]>();
const queueOf = (site: object) => {
  const q = queues.get(site) ?? [];
  queues.set(site, q);
  return q;
};

/** How many times, each alone, a High or Critical must be seen again (Lucky, round 7). */
export const REPEATS = 3;

/** Pure: the verdict after the repeats alone and the other method. */
export function finalVerdict(seen: number, repeats: number, otherMethod: boolean | undefined): { keep: boolean; why: string } {
  if (seen < repeats) return { keep: false, why: `Seen ${seen} of ${repeats} times when the page was opened again on its own, so it is not counted as a bug.` };
  if (otherMethod === undefined) return { keep: false, why: `Seen ${seen} of ${repeats} times on its own, but no different method could check it, so it is not counted as a bug.` };
  if (!otherMethod) return { keep: false, why: `Seen ${seen} of ${repeats} times on its own in Chromium, but not by a different method (another browser engine), so it is not counted as a bug.` };
  return { keep: true, why: "" };
}

/**
 * Another browser for the different method: Firefox, else WebKit (both are in the Docker image),
 * else, on a machine without them, a separate full Chromium browser (not the test's headless one),
 * named as such in the report.
 */
async function otherEngine(): Promise<{ browser: Browser; name: string } | undefined> {
  const server = process.env.HTTPS_PROXY || process.env.https_proxy;
  const proxy = server ? { proxy: { server, bypass: process.env.NO_PROXY || process.env.no_proxy } } : {};
  for (const [type, name] of [[firefox, "Firefox"], [webkit, "WebKit (Safari's engine)"]] as const) {
    const b = await type.launch(proxy).catch(() => undefined);
    if (b) return { browser: b, name };
  }
  const full = await chromium.launch({ ...proxy, channel: "chromium" }).catch(() => undefined);
  return full ? { browser: full, name: "a separate full Chromium browser (Firefox and WebKit are not installed on this server)" } : undefined;
}

/**
 * Runs one agent on a new page of `context`, alone, and says which of the rules it saw. A check
 * that proves a problem a second, different way itself (the keyboard check sends the key straight
 * to the field) sets `confirmedBy`: those proofs come back in `proofs`.
 */
async function runAlone(context: BrowserContext, p: PendingSevere, proofs?: Map<string, string>): Promise<Set<string>> {
  const page = await context.newPage();
  const guard = await readOnly(page).catch(() => undefined);
  try {
    if (p.viewport) await page.setViewportSize(p.viewport);
    const signals = listen(page);
    await page.goto(p.url, { waitUntil: "load", timeout: 45_000 });
    await p.prepare(page);
    const first = await p.agent.run({ ...p.ctx(), page, signals, browser: context });
    const popups = await closePopups(page).catch(() => ({ open: 0, left: 0 }));
    const second = popups.open ? await p.agent.run({ ...p.ctx(), page, signals, browser: context }) : first;
    // Seen with the page as it opens and still there once pop-ups are closed.
    const both = second.filter((x) => first.some((y) => y.rule === x.rule));
    for (const x of both) if (x.confirmedBy) proofs?.set(x.rule, x.confirmedBy);
    return new Set(both.map((x) => x.rule));
  } finally {
    await guard?.off().catch(() => {});
    await page.close().catch(() => {});
  }
}

/**
 * Round 7 (Lucky): every High and Critical a page check found is checked again once every page is
 * tested, so nothing else loads at the same time: the page is opened ${REPEATS} times, each alone in
 * a fresh tab, and once more by a different method (the same check in another browser engine,
 * Firefox or WebKit), unless the check proved it a different way itself in every repeat (its
 * `confirmedBy`). Only a problem seen every time, and by the other method, is a bug; the rest go
 * to "Needs manual check" with what was seen.
 */
export async function confirmAlone(context: BrowserContext, site: object, log: (m: string) => void = () => {}, signal?: AbortSignal): Promise<void> {
  const q = queueOf(site).splice(0);
  if (!q.length) return;
  // One visit per page, check and screen size covers every serious finding it had there.
  const groups = new Map<string, PendingSevere[]>();
  for (const p of q) {
    const k = `${p.url}|${p.agent.id}|${p.viewport?.width ?? 0}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  log(`Re-testing ${q.length} High or Critical finding${q.length === 1 ? "" : "s"} on their own: ${REPEATS} times each, then in another browser engine`);
  let other: Awaited<ReturnType<typeof otherEngine>> | null = null;
  let otherCtx: BrowserContext | undefined;
  /** Rules confirmed (or not) on this many pages decide for their other pages, to keep the test short. */
  const byRule = new Map<string, { kept: number; not: number; how: string }>();
  try {
    for (const list of groups.values()) {
      signal?.throwIfAborted();
      const p0 = list[0];
      const decided = list.filter((p) => {
        const r = byRule.get(p.f.rule);
        return r && r.kept + r.not >= RECHECKS_PER_RULE;
      });
      for (const p of decided) {
        const r = byRule.get(p.f.rule)!;
        if (r.kept > r.not) {
          p.f.reproduced = { tries: REPEATS + 1, failed: REPEATS + 1 };
          p.f.confidence = "high";
          p.f.confirmedBy = `The same problem was confirmed on ${r.kept} other pages of this site (${r.how})`;
        } else toManual(p.f, "not-confirmed", `The same check was not confirmed on ${r.not} other pages of this site (3 repeats alone and another browser engine), so it is not counted as a bug.`);
      }
      const todo = list.filter((p) => !decided.includes(p));
      if (!todo.length) continue;
      const seen = new Map<string, number>(todo.map((p) => [p.f.rule, 1])); // the first fresh copy counted
      /** The check's own different method, when it proved the problem a second way in every repeat. */
      const own = new Map<string, string>(todo.filter((p) => p.f.confirmedBy).map((p) => [p.f.rule, p.f.confirmedBy!]));
      for (let i = 1; i < REPEATS; i++) {
        const proofs = new Map<string, string>();
        const rules = await runAlone(context, p0, proofs).catch(() => new Set<string>());
        for (const p of todo) if (rules.has(p.f.rule)) seen.set(p.f.rule, (seen.get(p.f.rule) ?? 0) + 1);
        for (const r of [...own.keys()]) if (!proofs.has(r)) own.delete(r);
      }
      let otherSeen: Set<string> | undefined;
      // Another browser engine only for what the check could not prove a second way itself.
      if (todo.some((p) => (seen.get(p.f.rule) ?? 0) >= REPEATS && !own.has(p.f.rule))) {
        if (other === null) {
          other = await otherEngine();
          if (other) {
            const state = await context.storageState().catch(() => undefined);
            otherCtx = await other.browser.newContext({ viewport: p0.viewport ?? { width: 1366, height: 900 }, ...(state ? { storageState: state } : {}) });
          }
        }
        if (otherCtx) otherSeen = await runAlone(otherCtx, p0).catch(() => undefined);
      }
      for (const p of todo) {
        const n = seen.get(p.f.rule) ?? 0;
        const proof = own.get(p.f.rule);
        const v = finalVerdict(n, REPEATS, proof ? true : otherSeen ? otherSeen.has(p.f.rule) : undefined);
        const r = byRule.get(p.f.rule) ?? { kept: 0, not: 0, how: "" };
        if (v.keep) {
          const how = proof
            ? `Seen ${n} of ${REPEATS} times, each time alone in a fresh tab, and proved a different way: ${proof.replace(/^./, (c) => c.toLowerCase()).replace(/\.$/, "")}`
            : `Seen ${n} of ${REPEATS} times, each time alone in a fresh tab, and again in ${other?.name ?? "another browser engine"}`;
          p.f.reproduced = { tries: REPEATS + 1, failed: REPEATS + 1 };
          p.f.confidence = "high";
          p.f.confirmedBy = how;
          if (!/each time alone/.test(p.f.detail)) p.f.detail += ` ${how}.`;
          r.kept++;
          r.how = how;
        } else {
          p.f.confidence = "low";
          p.f.reproduced = { tries: REPEATS + (otherSeen ? 1 : 0), failed: n };
          toManual(p.f, "not-confirmed", v.why);
          r.not++;
          log(`${p.f.title} on ${p.url}: ${v.why}`);
        }
        byRule.set(p.f.rule, r);
      }
    }
  } finally {
    await otherCtx?.close().catch(() => {});
    if (other) await other.browser.close().catch(() => {});
  }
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
      if (!applyVerdict(f, v, 1, { f, agent, url: args.url, ctx: args.ctx, prepare: args.prepare, viewport: args.page.viewportSize(), site: args.site })) drop.add(f);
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
        if (!applyVerdict(f, v, popups.open ? 3 : 2, { f, agent, url: args.url, ctx: args.ctx, prepare: args.prepare, viewport: args.page.viewportSize(), site: args.site })) drop.add(f);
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
