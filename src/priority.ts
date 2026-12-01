import type { IssueGroup } from "./group.js";
import type { Finding, ScanResult, Severity } from "./types.js";
import { groupFindings } from "./group.js";

/*
 * "What do I fix first?" A score of 69 means little on its own, so the report leads with the five
 * fixes that matter most. Rank = how bad (severity) × how many people it reaches (pages, and
 * whether it breaks a main task) × how sure the test is (confidence). Priority P1-P4 is the same
 * idea in words a project manager uses.
 */

const SEV_WEIGHT: Record<Severity, number> = { critical: 100, high: 40, medium: 12, low: 3, info: 0 };
const CONF_WEIGHT = { high: 1, medium: 0.75, low: 0.4 } as const;
/** Rules that mean a main task is broken (the thing visitors come for). */
const TASK = /^(ai-tester:(upload-convert|login|cart-checkout|contact-submit|search)$|journey:|page-load-failed|page-error-status|broken-link$|track:ga4-silent|infra:domain-expiring)/;

export function rankOf(g: Pick<IssueGroup, "severity" | "pages" | "first">): number {
  const conf = CONF_WEIGHT[g.first.confidence ?? "high"];
  const spread = 1 + Math.log2(Math.max(1, g.pages.length));
  const task = TASK.test(g.first.rule) ? 1.6 : 1;
  return SEV_WEIGHT[g.severity] * spread * task * conf;
}

export function priorityOf(g: Pick<IssueGroup, "severity" | "pages" | "first">): NonNullable<Finding["priority"]> {
  const r = rankOf(g);
  if (r >= 100) return "P1";
  if (r >= 35) return "P2";
  if (r >= 10) return "P3";
  return "P4";
}

export interface TopFix {
  group: IssueGroup;
  priority: NonNullable<Finding["priority"]>;
  /** One line on why it matters, in plain words (the first sentence of the detail). */
  why: string;
}

const firstSentence = (s: string) => {
  const m = /^(.{20,220}?[.!?])(\s|$)/.exec(s);
  return (m ? m[1] : s.slice(0, 200)).trim();
};

/** The fixes to do first, best first. Info-level notes never make the list. */
export function topFixes(groups: IssueGroup[], n = 5): TopFix[] {
  return groups
    .filter((g) => g.severity !== "info")
    .map((g) => ({ g, r: rankOf(g) }))
    .sort((a, b) => b.r - a.r)
    .slice(0, n)
    .map(({ g }) => ({ group: g, priority: priorityOf(g), why: firstSentence(g.first.detail) }));
}

/** A few plain sentences on the result, for the top of the report (used when there is no AI summary too). */
export function plainSummary(result: Pick<ScanResult, "findings" | "pages" | "overallScore" | "incomplete">, unit = "page"): string {
  const groups = groupFindings(result.findings).filter((g) => g.severity !== "info");
  const crit = groups.filter((g) => g.severity === "critical").length;
  const high = groups.filter((g) => g.severity === "high").length;
  const tasks = result.findings.filter((f) => f.rule.startsWith("ai-tester:"));
  const caseNames = new Set(tasks.map((f) => f.title));
  const parts: string[] = [];
  parts.push(`We tested ${result.pages.length} ${unit}${result.pages.length === 1 ? "" : "s"} and found ${groups.length} distinct issue${groups.length === 1 ? "" : "s"}.`);
  if (crit || high) parts.push(`${crit ? `${crit} critical` : ""}${crit && high ? " and " : ""}${high ? `${high} high` : ""} need fixing first: they break something visitors do, or put data at risk.`);
  else parts.push("Nothing critical or high was found; what is left is polish.");
  if (caseNames.size) parts.push(`The AI tester tried the site's tasks like a person: ${caseNames.size} task${caseNames.size === 1 ? "" : "s"} failed (each re-run before being reported).`);
  if (result.incomplete?.length) parts.push(`${result.incomplete.length} check${result.incomplete.length === 1 ? "" : "s"} could not run, so the score is incomplete.`);
  return parts.join(" ");
}
