import { CATEGORY_NAME, partialAreas, type Bug } from "./bugs.js";
import { checkOutcomes } from "./outcomes.js";
import { SMOKE } from "./tester/proof.js";
import type { Category, ScanResult, Severity, TestPlan } from "./types.js";

/*
 * Round 9 (Lucky: "a release summary with coverage, 'not tested and why', risks, and a Go / No-go
 * recommendation").
 *
 * The rules a senior QA lead uses, written down so every report decides the same way:
 * - No-go: a Critical bug; a High bug confirmed by a second, different method; the sign-in failed
 *   (so the signed-in product was not tested); or a main journey (the smoke tasks) failed.
 * - Go with risks: High bugs not yet confirmed, Medium bugs, checks that could not run, tasks that
 *   need a person, or a risk from the test plan that no check covered.
 * - Go: none of these.
 * It is a recommendation: the owner decides, and the reasons are listed so they can.
 */

export type Decision = "go" | "go-with-risks" | "no-go";

export interface ReleaseSummary {
  decision: Decision;
  /** One plain sentence. */
  headline: string;
  reasons: string[];
  coverage: { area: string; status: "tested" | "partly" | "not-tested"; detail: string }[];
  notTested: { what: string; why: string }[];
  risks: { risk: string; level: Exclude<Severity, "info">; status: string }[];
  /**
   * Round 10: risks outside this release (another party's look-alike domain): shown apart, never a
   * reason for No-go on their own.
   */
  outside: { risk: string; level: Exclude<Severity, "info">; status: string }[];
}

/** The AI tester's tasks, as the report keeps them. */
interface TaskLite {
  title: string;
  status: "passed" | "failed" | "blocked" | "skipped";
  manual?: boolean;
  kind?: string;
}

/** The main journeys (the smoke tasks): the first thing to check after a release. */
const SMOKE_KINDS = new Set<string>(SMOKE);

const WORDS = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !/^(that|this|with|from|what|when|data|page|pages|site|they|their|have|does|more)$/.test(w)));

/** How a plan risk fared: seen as a bug, covered by a check that passed, or not covered. Pure. */
export function riskStatus(risk: string, bugs: Pick<Bug, "title" | "severity">[], tasks: TaskLite[]): { level: Exclude<Severity, "info">; status: string } {
  const w = WORDS(risk);
  const hit = (t: string) => [...WORDS(t)].filter((x) => w.has(x) || [...w].some((y) => y.length > 4 && (x.startsWith(y.slice(0, 5)) || y.startsWith(x.slice(0, 5))))).length;
  const bug = bugs.filter((b) => hit(b.title) >= 1).sort((a, b) => ["critical", "high", "medium", "low"].indexOf(a.severity) - ["critical", "high", "medium", "low"].indexOf(b.severity))[0];
  if (bug) return { level: bug.severity, status: `Seen: ${bug.title}` };
  const task = tasks.filter((t) => t.status !== "skipped" && hit(t.title) >= 1);
  if (task.some((t) => t.status === "failed")) return { level: "medium", status: `A task failed: ${task.find((t) => t.status === "failed")!.title}` };
  if (task.some((t) => t.status === "passed")) return { level: "low", status: `Covered, no problem seen: ${task.find((t) => t.status === "passed")!.title}` };
  if (task.length) return { level: "medium", status: `Needs manual check: ${task[0].title}` };
  return { level: "medium", status: "Not covered by this test: check it by hand or add it to the plan's requirements" };
}

/** The release summary of a finished test. Pure, for tests and the reports. */
export function releaseSummary(r: Pick<ScanResult, "agentStats" | "tools" | "pages" | "notTested" | "scores" | "signIn" | "manual" | "findings">, allBugs: Pick<Bug, "title" | "severity" | "confidence" | "id" | "outside">[], plan?: TestPlan): ReleaseSummary {
  // Round 10 (Lucky: "do not let them alone cause a NO-GO"): risks outside the release are listed apart.
  const bugs = allBugs.filter((b) => !b.outside);
  const outsideBugs = allBugs.filter((b) => b.outside);
  const outcomes = checkOutcomes(r);
  const partial = partialAreas(r);
  const tester = (r.tools ?? []).find((t) => t.id === "ai-tester");
  const tasks = ((tester?.tasks ?? []) as TaskLite[]).filter((t) => t.status !== "skipped");
  const critical = bugs.filter((b) => b.severity === "critical");
  const highSure = bugs.filter((b) => b.severity === "high" && (b.confidence ?? "high") === "high");
  const highUnsure = bugs.filter((b) => b.severity === "high" && (b.confidence ?? "high") !== "high");
  const medium = bugs.filter((b) => b.severity === "medium");
  const smokeFailed = tasks.filter((t) => t.status === "failed" && t.kind && SMOKE_KINDS.has(t.kind));
  const couldNot = outcomes.list.filter((o) => o.outcome === "could-not-test");
  const manual = (r.manual?.length ?? 0) + tasks.filter((t) => t.status === "blocked" && t.manual).length;
  const signInFailed = Boolean(r.signIn && !r.signIn.ok);

  // Coverage: every area the score has, and the AI tester's tasks.
  const coverage: ReleaseSummary["coverage"] = (Object.keys(r.scores) as Category[]).map((c) => ({
    area: CATEGORY_NAME[c] ?? c,
    status: r.notTested?.[c] ? ("not-tested" as const) : partial.has(c) ? ("partly" as const) : ("tested" as const),
    detail: r.notTested?.[c] ?? (partial.has(c) ? "Some of its checks could not run (see below)." : `Score ${r.scores[c]}.`),
  }));
  for (const [c, why] of Object.entries(r.notTested ?? {}) as [Category, string][]) if (!(c in r.scores)) coverage.push({ area: CATEGORY_NAME[c] ?? c, status: "not-tested", detail: why });
  if (tasks.length) {
    const n = (s: TaskLite["status"]) => tasks.filter((t) => t.status === s).length;
    coverage.push({ area: "Tested like a human (AI tester)", status: n("blocked") ? "partly" : "tested", detail: `${tasks.length} tasks: ${n("passed")} passed, ${n("failed")} failed, ${n("blocked")} could not test or need a person.` });
  }
  if (signInFailed) coverage.push({ area: "Signed-in product", status: "not-tested", detail: `The sign-in failed: ${(r.signIn?.error ?? "").slice(0, 160)}` });

  const notTested: ReleaseSummary["notTested"] = [
    ...couldNot.map((o) => ({ what: o.name, why: o.why ?? "It could not run." })),
    ...tasks.filter((t) => t.status === "blocked").map((t) => ({ what: t.title, why: t.manual ? "Needs a person to check (the tool could not confirm it by a second method)." : "The tool could not do one of its steps." })),
  ].slice(0, 15);

  const risks: ReleaseSummary["risks"] = [
    ...[...critical, ...highSure, ...highUnsure].slice(0, 5).map((b) => ({ risk: b.title, level: b.severity, status: `Open bug ${b.id}${b.severity === "high" && (b.confidence ?? "high") !== "high" ? " (not yet confirmed by a second method)" : ""}` })),
    ...(plan ? planRisks(plan).map((risk) => ({ risk, ...riskStatus(risk, bugs, tasks) })) : []),
  ];

  const reasons: string[] = [];
  let decision: Decision = "go";
  if (critical.length) reasons.push(`${critical.length} Critical bug${critical.length === 1 ? "" : "s"}: ${critical.slice(0, 2).map((b) => b.title).join("; ")}.`);
  if (highSure.length) reasons.push(`${highSure.length} confirmed High bug${highSure.length === 1 ? "" : "s"}: ${highSure.slice(0, 2).map((b) => b.title).join("; ")}.`);
  if (signInFailed) reasons.push("The sign-in failed, so the signed-in product was not tested.");
  if (smokeFailed.length) reasons.push(`A main journey failed: ${smokeFailed.slice(0, 2).map((t) => t.title).join("; ")}.`);
  if (reasons.length) decision = "no-go";
  const soft: string[] = [];
  if (highUnsure.length) soft.push(`${highUnsure.length} High bug${highUnsure.length === 1 ? "" : "s"} not yet confirmed by a second method.`);
  if (medium.length) soft.push(`${medium.length} Medium bug${medium.length === 1 ? "" : "s"} to fix soon.`);
  if (couldNot.length) soft.push(`${couldNot.length} check${couldNot.length === 1 ? "" : "s"} could not run (see "Not tested and why").`);
  if (manual) soft.push(`${manual} item${manual === 1 ? "" : "s"} need${manual === 1 ? "s" : ""} a person to check.`);
  const uncovered = risks.filter((x) => /^Not covered/.test(x.status));
  if (uncovered.length) soft.push(`${uncovered.length} risk${uncovered.length === 1 ? "" : "s"} from the test plan not covered by this test.`);
  if (decision === "go" && soft.length) decision = "go-with-risks";
  reasons.push(...soft);
  if (!reasons.length) reasons.push("No Critical, High or Medium bugs, every check ran, and nothing needs a person.");
  const headline =
    decision === "no-go"
      ? "No-go: fix the blocking problems below, then test again."
      : decision === "go-with-risks"
        ? "Go with risks: nothing blocks the release, but the points below should be known and planned."
        : "Go: nothing found that should stop the release.";
  if (outsideBugs.length) reasons.push(`${outsideBugs.length} risk${outsideBugs.length === 1 ? "" : "s"} outside this release (for example a look-alike domain someone else owns): listed apart, not a reason to stop the release.`);
  const outside = outsideBugs.slice(0, 8).map((b) => ({ risk: b.title, level: b.severity, status: `Outside this release (bug ${b.id}): not the site's own code or servers` }));
  return { decision, headline, reasons, coverage, notTested, risks, outside };
}

/** The plan's risks, one per line (the tool's own "seen in the last test" notes left out). Pure. */
export function planRisks(plan: TestPlan): string[] {
  return plan.risks
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 3 && !/^(seen|failed) in the last test:/i.test(l))
    .slice(0, 8);
}

export const DECISION_WORD: Record<Decision, string> = { go: "GO", "go-with-risks": "GO WITH RISKS", "no-go": "NO-GO" };
