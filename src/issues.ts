import { randomUUID } from "node:crypto";
import { WEB_AGENTS } from "./agents/registry.js";
import { groupFindings, issueKey } from "./group.js";
import type { Issue, IssueStatus, Project, Run, RunDiff } from "./types.js";

/** Statuses where the issue is still a problem. */
/** Every place an issue was seen is kept (up to this many), so the board can list them all. */
const MAX_OCCURRENCES = 1000;

export const ACTIVE: IssueStatus[] = ["open", "in_progress", "reopened", "fixed"];
const CLOSED: IssueStatus[] = ["verified"];

const SITE_AGENTS = new Set(WEB_AGENTS.filter((a) => a.stage === "site").map((a) => a.id));

/**
 * Timing results (load speed, server response, layout jumps, slow API endpoints) change from run
 * to run on the same site, so these issues are verified or reopened only when two runs in a row agree.
 */
export const TIMING_RULES = new Set(["perf:lcp", "perf:ttfb", "perf:cls", "slow-page", "api:slow", "app:call-slow"]);
/** Speed results that change from run to run, including Lighthouse's speed findings. */
export const isTimingRule = (rule: string) => TIMING_RULES.has(rule) || rule.startsWith("lighthouse:perf-");
const SETTLE_RUNS = 2;

/** Short uppercase key prefix for a project name, like Jira: "GLV Infotech" -> "GLV". */
export function projectKey(name: string, taken: string[] = []): string {
  const words = name
    .replace(/^https?:\/\/(www\.)?/i, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  let base = (words.length > 1 ? words.slice(0, 4).map((w) => w[0]).join("") : (words[0] ?? "PRJ").slice(0, 4)).toUpperCase();
  if (base.length < 2) base = (words[0] ?? "PRJ").slice(0, 3).toUpperCase();
  base = base.replace(/^[0-9]+/, "") || "PRJ";
  let key = base.slice(0, 5);
  for (let n = 2; taken.includes(key); n++) key = `${base.slice(0, 4)}${n}`;
  return key;
}

/**
 * Updates the project's issue list from a finished run (the regression check):
 * - a problem seen for the first time becomes a new open issue
 * - an issue that was fixed or verified and is found again is reopened (a regression)
 * - an active issue that is no longer found, on pages this run tested again, is verified as fixed
 * Info-level findings and the scanner's own errors never become issues.
 */
/** The checks (agents and tool.<id>) that really ran and finished in a run, or null when the run does not say. */
function checksThatRan(run: Run | undefined): Set<string> | null {
  if (!run?.result || !run.agents) return null;
  const all = new Set([...run.agents, ...(run.tools ?? []).map((t) => `tool.${t.id}`)]);
  for (const s of run.result.agentStats ?? []) if (s.untested || s.skipped) all.delete(s.id);
  return all;
}

const keyNumber = (i: Issue) => Number(i.key.split("-").pop()) || 0;

/**
 * Matches the stored issues to today's issue keys. Issues saved before the key ignored units and
 * plurals ("1 focused item is hidden" and "8 focused items are hidden") now share one key: the
 * oldest open one keeps it, and the others are closed as merged into it.
 */
function matchExisting(existing: Issue[]): { byKey: Map<string, Issue>; keyOf: Map<string, string>; merged: Issue[] } {
  const byKey = new Map<string, Issue>();
  const keyOf = new Map<string, string>();
  const merged: Issue[] = [];
  const order = [...existing].sort(
    (a, b) => Number(!ACTIVE.includes(a.status)) - Number(!ACTIVE.includes(b.status)) || keyNumber(a) - keyNumber(b),
  );
  for (const i of order) {
    if (i.mergedInto) continue;
    const key = issueKey(i);
    const had = byKey.get(key);
    if (had) merged.push({ ...i, mergedInto: had.key });
    else {
      byKey.set(key, i);
      keyOf.set(i.id, key);
    }
  }
  return { byKey, keyOf, merged };
}

export function syncIssues(
  project: Project,
  run: Run,
  existing: Issue[],
  now = new Date().toISOString(),
  /** The project's test before this one, to tell "new on the site" from "first time checked". */
  previous?: Run,
): { changed: Issue[]; created: Issue[]; diff: RunDiff; project: Project } {
  const result = run.result;
  if (!result) throw new Error("The run has no result to compare.");
  const groups = groupFindings(result.findings.filter((f) => f.severity !== "info" && f.rule !== "check-error"));
  const { byKey: byFingerprint, keyOf, merged } = matchExisting(existing);
  const ranBefore = checksThatRan(previous);
  /** Pages each partial tool really looked at (W3C checker: the first 20, Lighthouse: the start page). */
  const toolChecked = new Map((result.tools ?? []).filter((t) => t.checked).map((t) => [`tool.${t.id}`, new Set(t.checked)]));
  // Pages that failed, crashed or refused us were not really looked at, so their issues stay as they are.
  const looked = result.pages.filter((p) => !p.error && !p.skipped && p.status !== null && ![401, 403, 429].includes(p.status) && p.status < 500);
  const scanned = new Set(looked.flatMap((p) => [p.url, p.redirectedFrom].filter(Boolean) as string[]));
  if (looked.length) for (const u of result.scanned ?? []) scanned.add(u);
  // Outside tools count as agents named tool.<id> (tool.zap, tool.lighthouse...).
  const ranAgents = run.agents ? new Set([...run.agents, ...(run.tools ?? []).map((t) => `tool.${t.id}`)]) : null;
  // Agents that could not do their check, or were left out on purpose, did not look again.
  const notRun = new Set((result.agentStats ?? []).filter((s) => s.untested || s.skipped).map((s) => s.id));
  // What this test could not confirm, by rule and page and by check and page.
  const unsure = new Set((result.manual ?? []).flatMap((m) => [`${m.rule}|${m.pageUrl}`, ...(m.agent ? [`${m.agent}|${m.pageUrl}`] : [])]));
  const diff: RunDiff = { new: 0, fixed: 0, reopened: 0, open: 0 };
  const changed: Issue[] = [];
  const created: Issue[] = [];
  let seq = project.issueSeq;
  const seen = new Set<string>();
  for (const m of merged) {
    if (m.status === "verified" || m.status === "wont_fix" || m.status === "false_alarm") {
      changed.push({ ...m, updatedAt: now });
      continue;
    }
    changed.push({
      ...m,
      status: "verified",
      updatedAt: now,
      history: [...m.history, { at: now, type: "status", text: `Merged into ${m.mergedInto}: the same problem (only a number differed, or another check reported the same bug).`, runId: run.id }],
    });
  }

  for (const g of groups) {
    seen.add(g.key);
    const f = g.first;
    const occurrences = g.items.slice(0, MAX_OCCURRENCES).map((i) => ({ pageUrl: i.pageUrl, evidence: i.evidence?.split("\n")[0] }));
    const prev = byFingerprint.get(g.key);
    if (!prev) {
      seq += 1;
      const issue: Issue = {
        id: randomUUID(),
        key: `${project.key}-${seq}`,
        projectId: project.id,
        fingerprint: g.key,
        rule: f.rule,
        agent: f.agent,
        title: f.title,
        detail: f.detail,
        category: f.category,
        severity: g.severity,
        status: "open",
        occurrences,
        firstSeenRunId: run.id,
        lastSeenRunId: run.id,
        firstSeenAt: now,
        lastSeenAt: now,
        updatedAt: now,
        history: [{ at: now, type: "created", text: `Found by test run on ${g.pages.length} page(s)`, runId: run.id }],
      };
      created.push(issue);
      diff.new++;
      // A check that could not run or finish last time (a tool that timed out) looks for the first time.
      if (ranBefore && f.agent && !ranBefore.has(f.agent)) diff.firstChecked = (diff.firstChecked ?? 0) + 1;
      continue;
    }
    const issue: Issue = {
      ...prev,
      fingerprint: g.key,
      title: f.title,
      detail: f.detail,
      severity: g.severity,
      occurrences,
      lastSeenRunId: run.id,
      lastSeenAt: now,
      updatedAt: now,
      history: [...prev.history],
    };
    const timing = isTimingRule(prev.rule);
    if (prev.missedRuns) issue.missedRuns = 0;
    if ((prev.status === "fixed" || CLOSED.includes(prev.status)) && timing && (prev.backRuns ?? 0) + 1 < SETTLE_RUNS) {
      issue.backRuns = (prev.backRuns ?? 0) + 1;
      issue.history.push({
        at: now,
        type: "seen",
        text: "Slow again in this run. Speed changes from run to run, so it reopens only if the next test finds it too.",
        runId: run.id,
      });
    } else if (prev.status === "fixed" || CLOSED.includes(prev.status)) {
      issue.backRuns = 0;
      issue.status = "reopened";
      issue.history.push({
        at: now,
        type: "regression",
        text: `Came back: found again after it was marked ${prev.status === "fixed" ? "fixed" : "verified"}`,
        runId: run.id,
      });
      diff.reopened++;
    }
    changed.push(issue);
  }

  for (const prev of existing) {
    const key = keyOf.get(prev.id);
    if (!key || seen.has(key)) continue;
    // Found by a person in a manual test: only a person closes it.
    if (prev.agent === "manual") continue;
    // Only call it fixed when this run actually looked again: the agent ran and the pages were re-tested.
    const agentRan = !prev.agent || ((!ranAgents || ranAgents.has(prev.agent)) && !notRun.has(prev.agent));
    const lookedAgain =
      result.complete ||
      // Site-wide agents and the outside tools check the whole site again on every run, except
      // after a failed sign-in (Round 7): then only the public pages were looked at.
      (result.signIn?.ok !== false && prev.agent && (SITE_AGENTS.has(prev.agent) || prev.agent.startsWith("tool.")) && looked.length > 0) ||
      prev.occurrences.some((o) => scanned.has(o.pageUrl));
    // A tool that checks only some pages looked again only if it checked one of the issue's pages.
    const toolPages = prev.agent ? toolChecked.get(prev.agent) : undefined;
    if (toolPages && !prev.occurrences.some((o) => toolPages.has(o.pageUrl))) continue;
    if (!agentRan || !lookedAgain) continue;
    // Round 6: this test could not confirm it on that page ("Needs manual check"), which is not fixed.
    if (prev.occurrences.some((o) => unsure.has(`${prev.rule}|${o.pageUrl}`) || (prev.agent && unsure.has(`${prev.agent}|${o.pageUrl}`)))) continue;
    const timing = isTimingRule(prev.rule);
    if (!ACTIVE.includes(prev.status)) {
      // A closed speed issue that was slow once but not this time: the count starts again.
      if (timing && prev.backRuns) changed.push({ ...prev, backRuns: 0, updatedAt: now });
      continue;
    }
    // Round 7 (Lucky): "Fixed" only after 2 clean tests in a row that looked again, for every check.
    if ((prev.missedRuns ?? 0) + 1 < SETTLE_RUNS) {
      changed.push({
        ...prev,
        missedRuns: (prev.missedRuns ?? 0) + 1,
        updatedAt: now,
        history: [
          ...prev.history,
          {
            at: now,
            type: "seen",
            text: timing ? "Not slow in this run. Speed changes from run to run, so it is verified once the next test agrees." : "Not found this time. It counts as fixed once the next test agrees (2 clean tests in a row).",
            runId: run.id,
          },
        ],
      });
      continue;
    }
    changed.push({
      ...prev,
      fingerprint: key,
      missedRuns: 0,
      status: "verified",
      updatedAt: now,
      history: [...prev.history, { at: now, type: "verified", text: "Not found in 2 tests in a row: fixed and verified", runId: run.id }],
    });
    diff.fixed++;
  }

  const finalStatus = new Map(existing.map((i) => [i.id, i.status]));
  for (const i of [...changed, ...created]) finalStatus.set(i.id, i.status);
  diff.open = [...finalStatus.values()].filter((s) => s !== "verified" && s !== "wont_fix" && s !== "false_alarm" && s !== "fixed").length;

  return { changed, created, diff, project: { ...project, issueSeq: seq } };
}
