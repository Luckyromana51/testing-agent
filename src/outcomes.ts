import type { ScanResult } from "./types.js";

/*
 * Every check ends in one of four results, and only four:
 * - Passed: it ran and found nothing wrong.
 * - Failed: it found at least one bug (the bugs are in the bug list).
 * - Could not test: it should have run but could not, with the reason (a firewall, no login, an error).
 * - Not applicable: it does not fit this site (no shop, no forms, signed-in pages and SEO...).
 * The last two go in one small box at the end, never in the bug list.
 */

export type Outcome = "passed" | "failed" | "could-not-test" | "not-applicable";

export interface CheckOutcome {
  name: string;
  outcome: Outcome;
  /** Why it could not test, or why it does not apply. */
  why?: string;
  bugs?: number;
}

/** Reasons that mean "this check does not fit the site", not "something stopped it". */
const NOT_APPLICABLE =
  /not meant for search|does not (fit|apply|use|have|sell)|not applicable|no (shop|store|cart|checkout|form|forms|login form|sign-up|search box|video|audio|map|address|file upload|upload|pdf|api|app|password field|embed|iframe)s?\b|nothing (to|that)|not a (shop|store|game|app|local business)|isn't a|is not a |only for (games|shops|apps|tv|watches|kiosks)|left out: the (tablet|phone) pass was turned off/i;

export function classifyReason(why: string): Exclude<Outcome, "passed" | "failed"> {
  return NOT_APPLICABLE.test(why) ? "not-applicable" : "could-not-test";
}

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
  const counts: Record<Outcome, number> = { passed: 0, failed: 0, "could-not-test": 0, "not-applicable": 0 };
  for (const c of list) counts[c.outcome]++;
  return { list, counts };
}

export const OUTCOME_LABEL: Record<Outcome, string> = { passed: "Passed", failed: "Failed", "could-not-test": "Could not test", "not-applicable": "Not applicable" };
