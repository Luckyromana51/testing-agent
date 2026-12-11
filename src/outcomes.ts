import type { ScanResult } from "./types.js";

/*
 * Every check ends in one of these results, and only these:
 * - Passed: it ran and found nothing wrong.
 * - Failed: it found at least one bug (the bugs are in the bug list).
 * - Could not test: it should have run but could not, with the reason (a firewall, no login, an error).
 * - Not connected (optional): it needs a connection the client may add (SSH, Hostinger, MCP...),
 *   or the owner's permission for checks that change data. Optional, so it never makes a score partial.
 * - Not applicable: it does not fit this site (no shop, no forms, signed-in pages and SEO...).
 * The last three go in one small box at the end, never in the bug list.
 */

export type Outcome = "passed" | "failed" | "could-not-test" | "not-connected" | "not-applicable";

export interface CheckOutcome {
  name: string;
  outcome: Outcome;
  /** Why it could not test, or why it does not apply. */
  why?: string;
  bugs?: number;
}

/** Reasons that mean "this check does not fit the site", not "something stopped it". */
const NOT_APPLICABLE =
  /not meant for search|does not (fit|apply|use|have|sell)|not applicable|no (shop|store|cart|checkout|form|forms|login form|sign-up|search box|video|audio|map|address|file upload|upload|pdf|api|app|password field|embed|iframe)s?\b|nothing (to|that)|not a (shop|store|game|app|local business)|isn't a (shop|store|game|app)|is not a (shop|store|game|app)\b|only for (games|shops|apps|tv|watches|kiosks)|left out: the (tablet|phone) pass was turned off/i;

/** Reasons that mean "an optional connection or permission was not added", not "something stopped it". */
const NOT_CONNECTED =
  /connections tab|has no (an? )?(ssh|hostinger|mcp|kubernetes|database|log|backup)\b[^.]*connection|no (ssh|hostinger|mcp) connection|not connected|runs only with consent|no permission from the client|needs? (the owner's|written) permission/i;

/**
 * A program error, a crash or a time-out: the check could not test, whatever words the message has
 * (Round 10, Lucky: "Lighthouse: Not applicable" was a crash, "... is not a function").
 */
const CRASH = /is not a function|is not iterable|cannot read propert|cannot set propert|is not defined|is undefined|undefined is not|TypeError|ReferenceError|SyntaxError|RangeError|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|timed? ?out|Timeout \d|stopped with (code|an error)|crash|Could not test/i;

export function classifyReason(why: string): Exclude<Outcome, "passed" | "failed"> {
  if (/^(Could not test \(sign-in failed\)|Sign-in failed)/.test(why)) return "could-not-test";
  if (!/^Not applicable\b/i.test(why) && CRASH.test(why)) return "could-not-test";
  return NOT_CONNECTED.test(why) ? "not-connected" : NOT_APPLICABLE.test(why) ? "not-applicable" : "could-not-test";
}

const RANK: Outcome[] = ["failed", "could-not-test", "passed", "not-connected", "not-applicable"];

export function checkOutcomes(result: Pick<ScanResult, "agentStats" | "tools" | "pages">): { list: CheckOutcome[]; counts: Record<Outcome, number> } {
  const list: CheckOutcome[] = [];
  for (const s of result.agentStats ?? []) {
    const why = s.untested ?? s.skipped;
    if (why) list.push({ name: s.name, outcome: classifyReason(why), why });
    else list.push({ name: s.name, outcome: s.findings ? "failed" : "passed", bugs: s.findings || undefined });
  }
  for (const t of result.tools ?? []) {
    if (t.status === "untested") list.push({ name: t.name, outcome: classifyReason(t.untested ?? ""), why: t.untested ?? "It could not run." });
    else list.push({ name: t.name, outcome: t.findings ? "failed" : "passed", bugs: t.findings || undefined });
  }
  for (const p of result.pages ?? []) if (p.blocked) list.push({ name: `Page ${p.url}`, outcome: "could-not-test", why: p.blocked });
  // A check listed twice (as a check and as a tool) is one check: the more telling result is kept.
  const byName = new Map<string, CheckOutcome>();
  for (const c of list) {
    const had = byName.get(c.name);
    if (!had || RANK.indexOf(c.outcome) < RANK.indexOf(had.outcome)) byName.set(c.name, had?.bugs && !c.bugs ? { ...c, bugs: had.bugs } : c);
  }
  const unique = [...byName.values()];
  const counts: Record<Outcome, number> = { passed: 0, failed: 0, "could-not-test": 0, "not-connected": 0, "not-applicable": 0 };
  for (const c of unique) counts[c.outcome]++;
  return { list: unique, counts };
}

/**
 * The one-line count for the report (Lucky, December 2026): "X checks ran, Y skipped (not
 * applicable)", then any that could not test or need an optional connection.
 */
export function ranLine(counts: Record<Outcome, number>): string {
  const ran = counts.passed + counts.failed;
  const extra = [
    counts["could-not-test"] ? `${counts["could-not-test"]} could not test` : "",
    counts["not-connected"] ? `${counts["not-connected"]} not connected (optional)` : "",
  ].filter(Boolean);
  return `${ran} check${ran === 1 ? "" : "s"} ran, ${counts["not-applicable"]} skipped (not applicable)${extra.length ? `, ${extra.join(", ")}` : ""}`;
}

export const OUTCOME_LABEL: Record<Outcome, string> = { passed: "Passed", failed: "Failed", "could-not-test": "Could not test", "not-connected": "Not connected (optional)", "not-applicable": "Not applicable" };

/** The reason for an optional check, said plainly: what to connect, not an error. */
export function notConnectedWhy(why: string): string {
  const kind = /hostinger/i.test(why) ? "a Hostinger connection" : /mcp/i.test(why) ? "an MCP connection" : /ssh/i.test(why) ? "an SSH connection" : /consent|permission/i.test(why) ? "the owner's permission for checks that change data" : "a connection";
  return /consent|permission/i.test(why)
    ? `Optional: runs when the project has ${kind} (or is marked as a test copy).`
    : `Optional: runs when the project has ${kind} (add it on the project's Connections tab).`;
}
