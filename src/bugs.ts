import { fixFor } from "./fixes.js";
import { groupFindings, SEVERITY_ORDER, type IssueGroup } from "./group.js";
import { priorityOf } from "./priority.js";
import type { Category, Finding, Issue, Run, Severity } from "./types.js";

/*
 * One bug list, used everywhere a client sees bugs (the online bug page, the short report, the
 * CSV and JSON for Jira or Linear): each bug once, with every page it is on, in one simple format.
 * Bugs a person marked as a false alarm are left out.
 */

export type BugChange = "new" | "came-back" | "still";

export interface Bug {
  /** The issue key used to match the same bug across tests (also the false-alarm key). */
  key: string;
  /** The project's issue number (GLV-12), when the issue board has it. */
  ref?: string;
  issueId?: string;
  title: string;
  severity: Exclude<Severity, "info">;
  priority: "P1" | "P2" | "P3" | "P4";
  category: Category;
  /** Every page it was found on. */
  pages: string[];
  /** Why it matters, in plain words. */
  why: string;
  steps: string[];
  expected: string;
  actual: string;
  screenshot?: string;
  fix: string;
  effort: "minutes" | "hours" | "days";
  /** Under 30 minutes to fix. */
  quickWin: boolean;
  confidence?: "high" | "medium" | "low";
  /** Compared with the last test. */
  change?: BugChange;
}

export const CATEGORY_NAME: Record<Category, string> = {
  functional: "Functional",
  accessibility: "Accessibility",
  seo: "SEO",
  security: "Security",
  performance: "Performance",
  mobile: "Mobile",
};

/**
 * Plain words only: tool names in brackets, internal ids (<hostCert#1>), long codes and
 * Set-Cookie strings stay in the technical evidence, not in the client's report.
 */
export function plainText(s: string): string {
  return s
    .replace(/\s*<[^<>]*#\d+>/g, "")
    .replace(/\s*\((testssl\.sh|nuclei|zap|axe|lighthouse|semgrep|trivy|nmap|wapiti|nikto)\)/gi, "")
    .replace(/^(testssl\.sh|nuclei|zap|nikto):\s*/i, "")
    .replace(/\b[\w-]+=[^;\s]{12,};(\s*(path|domain|expires|max-age|samesite|secure|httponly)[^;]*;?)+/gi, "(cookie details in the appendix)")
    .replace(/\b[A-Za-z0-9+/_-]{48,}={0,2}/g, "…")
    .replace(/\s{2,}/g, " ")
    .trim();
}

const firstSentence = (s: string) => {
  const m = /^(.{20,240}?[.!?])(\s|$)/.exec(s);
  return (m ? m[1] : s.slice(0, 220)).trim();
};

const where = (url: string) => {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? "the home page" : u.pathname;
  } catch {
    return url;
  }
};

/** The steps to see the bug: the tester's own steps when it has them, else open the page and look. */
function stepsOf(g: IssueGroup): string[] {
  if (g.first.steps?.length) return g.first.steps;
  const view = /phone|mobile|tap|small screen/i.test(`${g.first.title} ${g.first.rule}`) ? " on a phone (390 pixels wide)" : /tablet/i.test(g.first.title) ? " on a tablet" : "";
  return [`Open ${g.pages[0]}${view}`, `Look for this: ${firstSentence(plainText(g.first.title)).replace(/\.$/, "")}${g.first.screenshot ? " (see the picture)" : ""}`];
}

export function bugOf(g: IssueGroup, issue?: Issue, runId?: string): Bug {
  const f: Finding = g.first;
  const fix = fixFor(f);
  const detail = plainText(f.detail);
  let change: BugChange | undefined;
  if (issue && runId) {
    if (issue.history.some((h) => h.runId === runId && h.type === "regression")) change = "came-back";
    else if (issue.firstSeenRunId === runId) change = "new";
    else change = "still";
  }
  return {
    key: g.key,
    ref: issue?.key,
    issueId: issue?.id,
    title: plainText(f.title),
    severity: g.severity as Bug["severity"],
    priority: priorityOf(g),
    category: f.category,
    pages: g.pages,
    why: firstSentence(detail),
    steps: stepsOf(g),
    expected: f.expected ?? "No problem of this kind on the page.",
    actual: f.actual ?? `${firstSentence(detail)}${g.pages.length > 1 ? ` Seen on ${g.pages.length} pages, first on ${where(g.pages[0])}.` : ""}`,
    screenshot: f.screenshot,
    fix: plainText(fix.steps),
    effort: fix.effort,
    quickWin: fix.effort === "minutes",
    confidence: f.confidence,
    change,
  };
}

/** The keys a person marked as a false alarm in this project. */
export function falseAlarms(issues: Issue[]): Set<string> {
  return new Set(issues.filter((i) => i.status === "false_alarm").map((i) => i.fingerprint));
}

/** Every bug of a test, worst first, without false alarms and info notes. */
export function bugList(run: Pick<Run, "id" | "result">, issues: Issue[] = []): Bug[] {
  const hidden = falseAlarms(issues);
  const byKey = new Map(issues.map((i) => [i.fingerprint, i]));
  const groups = groupFindings((run.result?.findings ?? []).filter((f) => f.severity !== "info")).filter((g) => !hidden.has(g.key));
  return groups
    .map((g) => bugOf(g, byKey.get(g.key), run.id))
    .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.priority.localeCompare(b.priority) || b.pages.length - a.pages.length);
}

/** Bugs fixed in this test (found before, not found now), from the issue board. */
export function fixedSince(runId: string, issues: Issue[]): { ref: string; title: string }[] {
  return issues.filter((i) => i.history.some((h) => h.runId === runId && h.type === "verified")).map((i) => ({ ref: i.key, title: plainText(i.title) }));
}

const SEV_WORD: Record<Bug["severity"], string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
const PRIORITY_JIRA: Record<Bug["priority"], string> = { P1: "Highest", P2: "High", P3: "Medium", P4: "Low" };

const csvCell = (v: unknown) => {
  let s = String(v ?? "");
  // A cell that starts with = + - @ would run as a formula in Excel: keep it text.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * CSV that Jira's and Linear's CSV import read as-is: Summary/Title, Description, Priority,
 * Labels. The description holds the steps, expected and actual, the pages and the fix.
 */
export function bugsCsv(bugs: Bug[]): string {
  const head = ["Summary", "Description", "Priority", "Severity", "Labels", "Pages", "Steps to reproduce", "Expected", "Actual", "How to fix", "Quick win", "Change since last test", "Key"];
  const rows = bugs.map((b) => [
    b.title,
    [`Severity: ${SEV_WORD[b.severity]} (${b.priority})`, b.why, "", "Steps:", ...b.steps.map((s, i) => `${i + 1}. ${s}`), "", `Expected: ${b.expected}`, `Actual: ${b.actual}`, "", `Pages: ${b.pages.join(" ")}`, "", `How to fix: ${b.fix}`].join("\n"),
    PRIORITY_JIRA[b.priority],
    SEV_WORD[b.severity],
    [CATEGORY_NAME[b.category].toLowerCase(), "glv-test", ...(b.quickWin ? ["quick-win"] : [])].join(" "),
    b.pages.join(" "),
    b.steps.join(" / "),
    b.expected,
    b.actual,
    b.fix,
    b.quickWin ? "yes" : "",
    b.change ?? "",
    b.key,
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
