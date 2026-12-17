import { groupFindings } from "../group.js";
import { classifyReason } from "../outcomes.js";
import { CATEGORIES, type AgentStat, type Category, type Finding, type Severity } from "../types.js";

const PENALTY: Record<Severity, number> = {
  critical: 25,
  high: 10,
  medium: 4,
  low: 1,
  info: 0,
};

/**
 * Which categories had no check that could run, and which checks could not run at all.
 * A category is only "not tested" when every agent assigned to it was left out or could not run.
 * A check that does not fit the site ("Not applicable": no game on a website) or needs an optional
 * connection is not "incomplete": it never makes the score partial (Lucky, December 2026).
 */
export function coverage(stats: AgentStat[], categories: Category[]) {
  const notTested: Partial<Record<Category, string>> = {};
  for (const cat of categories) {
    const own = stats.filter((s) => s.category === cat);
    if (!own.length || own.some((s) => !s.untested && !s.skipped)) continue;
    notTested[cat] = own.find((s) => s.untested)?.untested ?? own[0].skipped ?? "No check could run.";
  }
  const incomplete = stats.filter((s) => s.untested && classifyReason(s.untested) === "could-not-test").map((s) => `${s.name}: ${s.untested}`);
  return { notTested, incomplete };
}

/**
 * Scores each category from 0 to 100. Each distinct issue takes points off once, by severity,
 * scaled by how widespread it is: half the penalty for an issue on one page, the full penalty for
 * one on every page. So a shared header problem counts as one issue, not one per page.
 *
 * With the agents' stats, categories that could not be tested get no score (never a free 100),
 * and the overall score averages only the categories that were tested.
 */
export const CAP = 69;

/** Frame rate and other numbers that depend on the test machine: shown, never scored. */
export function isEnvDependent(f: Pick<Finding, "rule" | "envDependent">): boolean {
  return Boolean(f.envDependent) || /^(game:low-fps|.+:low-fps|perf:fps.*)$/.test(f.rule);
}

/** Critical findings the test is sure of: reproduced or marked high confidence (checks that read a fact, like no HTTPS, are). */
export function verifiedCriticals(findings: Finding[]): Finding[] {
  return findings.filter((f) => f.severity === "critical" && (f.confidence ?? "high") === "high" && (!f.reproduced || f.reproduced.failed >= 2));
}

/** The total of an area's penalties, worst first, each further one weighing a little less. Pure, for tests. */
export function diminished(penalties: number[]): number {
  return [...penalties].sort((a, b) => b - a).reduce((sum, p, i) => sum + p / (1 + 0.25 * i), 0);
}

export function scoreFindings(
  findings: Finding[],
  pageCount: number,
  categories: Category[] = CATEGORIES,
  stats: AgentStat[] = [],
): {
  scores: Partial<Record<Category, number>>;
  overallScore: number;
  notTested?: Partial<Record<Category, string>>;
  incomplete?: string[];
  cap?: { score: number; by: string[] };
} {
  const { notTested, incomplete } = coverage(stats, categories);
  const tested = categories.filter((c) => !(c in notTested));
  const pages = Math.max(1, pageCount);
  const penalty = Object.fromEntries(tested.map((c) => [c, 0])) as Record<Category, number>;
  // Results that depend on the test machine (frame rate on a server with no graphics card) are shown, never scored.
  // Round 11 (Lucky A10: "Use diminishing returns so a score does not fall to 0 because of the
  // number of rules"): in each area the worst issue takes its full points, and each further one a
  // little less (the 5th takes half, the 13th a quarter). Many small issues lower a score; they
  // cannot wipe it out the way one blocking bug can.
  const each = Object.fromEntries(tested.map((c) => [c, [] as number[]])) as Record<Category, number[]>;
  for (const g of groupFindings(findings.filter((f) => !isEnvDependent(f)))) {
    if (!(g.first.category in penalty)) continue;
    const spread = Math.min(1, g.pages.length / pages);
    each[g.first.category].push(PENALTY[g.severity] * (0.5 + 0.5 * spread));
  }
  for (const cat of tested) penalty[cat] = diminished(each[cat]);
  const scores: Partial<Record<Category, number>> = {};
  for (const cat of tested) scores[cat] = Math.max(0, Math.round(100 - penalty[cat]));
  let overallScore = tested.length ? Math.round(tested.reduce((s, c) => s + (scores[c] ?? 100), 0) / tested.length) : 0;
  // A single verified critical issue (site down, no HTTPS, unusable for screen readers) caps the
  // grade. Only verified ones: a critical the test is not sure of (low or medium confidence) never caps.
  const capping = verifiedCriticals(findings);
  const uncapped = overallScore;
  if (capping.length && overallScore > CAP) overallScore = CAP;
  return {
    scores,
    overallScore,
    ...(overallScore !== uncapped ? { cap: { score: uncapped, by: capping.map((f) => f.title) } } : {}),
    ...(Object.keys(notTested).length ? { notTested } : {}),
    ...(incomplete.length ? { incomplete } : {}),
  };
}
