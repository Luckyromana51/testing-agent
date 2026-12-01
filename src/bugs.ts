import { fixFor } from "./fixes.js";
import { groupFindings, issueKey, SEVERITY_ORDER, type IssueGroup } from "./group.js";
import { scoreFindings } from "./runner/score.js";
import { priorityOf } from "./priority.js";
import type { Category, Finding, Issue, PageResult, Run, Severity } from "./types.js";

/*
 * One bug list, used everywhere a client sees bugs (the online bug page, the short report, the
 * CSV and JSON for Jira or Linear): each bug once, with every page it is on, in one simple format.
 * Bugs a person marked as a false alarm are left out.
 */

export type BugChange = "new" | "came-back" | "still";

/** What should happen, for the common checks (shown only when known). */
const EXPECTED: [RegExp, string][] = [
  [/^perf:lcp$/, "The main content shows within 2.5 s."],
  [/^perf:ttfb$/, "The server starts answering within 0.8 s."],
  [/^perf:cls$/, "Nothing on the page jumps while it loads (CLS under 0.1)."],
  [/^heavy-page$/, "The page downloads less than 3 MB."],
  [/^slow-page$/, "The page finishes loading within 10 s."],
  [/^(missing-alt|axe:image-alt)$/, "Every meaningful image has alternative text for screen readers."],
  [/^family:contrast$|contrast/, "Text has a contrast of at least 4.5:1 with its background (3:1 for large text)."],
  [/^family:small-targets$|target-size|tap-target/, "Buttons and links are at least 24 x 24 pixels (44 x 44 is better on phones)."],
  [/^family:sideways$|overflow|sideways/, "The page fits the screen width; nothing scrolls sideways."],
  [/^family:text-overlap$|overlap/, "No text sits on top of other text."],
  [/^family:consent-agree$|consent-/, "The \"I agree\" button is visible and can be pressed on every screen size."],
  [/^family:csp$|csp/, "Every page sends a strict Content-Security-Policy header."],
  [/^family:caa$/, "The domain has a CAA record naming the certificate authority it uses."],
  [/^family:weak-tls$|^testssl:/, "The server offers only TLS 1.2 and 1.3 with modern ciphers."],
  [/^family:lookalike$|^lookalike:/, "No one else owns domains that look like the site's."],
  [/^missing-meta-description|meta-description/, "Every page has a meta description of 50 to 160 characters."],
  [/^(missing-title|seo:title)/, "Every page has its own title."],
  [/^broken-link$/, "Every link opens a working page."],
  [/^page-error-status$|^page-load-failed$/, "The page opens without an error."],
  [/^forms:unnamed-fields$/, "Every form field has a name, so what visitors type is sent."],
  [/^js-exception$|console-error/, "No errors in the browser console."],
  [/^hack:hidden-links$/, "No hidden links to other sites."],
  [/^sec:no-https|^no-https|http-only/, "Every page is served over HTTPS."],
  [/^missing-header:|^header:/, "The page sends the recommended security header."],
];
export function expectedFor(key: string, rule: string): string | undefined {
  return EXPECTED.find(([re]) => re.test(key) || re.test(rule))?.[1];
}

/** Root-cause fixes for joined bugs (one fix for all the checks that saw it). */
const FAMILY_FIX: Record<string, string> = {
  "family:consent-agree": "Make the \"I agree\" button part of the page flow, not hidden under fixed menus or below a scroll box: give the policy text a max height, keep the button below it with enough bottom padding (at least the height of any fixed bottom menu), and test on a phone.",
  "family:text-overlap": "Remove fixed heights and absolute positions from the text boxes that collide, and let them grow with their content; check at phone, tablet and desktop widths.",
  "family:lookalike": "Check who owns each lookalike domain (whois). Report ones used for fraud to the registrar's abuse contact and CERT-In, warn customers, buy the most likely typos, and set DMARC to p=reject on your own domain.",
  "family:caa": "Add a CAA record in the DNS for the domain, naming only the certificate authority you use (for example: 0 issue \"letsencrypt.org\").",
  "family:csp": "Send one Content-Security-Policy header from the web server or CDN: start with Content-Security-Policy-Report-Only, list the scripts and styles the site really uses, remove 'unsafe-inline' and 'unsafe-eval', then switch it to enforcing.",
  "family:weak-tls": "Set the web server or CDN to Mozilla's \"intermediate\" TLS profile (ssl-config.mozilla.org): TLS 1.2 and 1.3 only, forward-secret AEAD ciphers, no CBC, session tickets rotated or off. This one change fixes all the HTTPS lines found.",
};

const NUM_UNIT = /(\d+(?:\.\d+)?)\s?(ms|s|KB|MB|fps|px)\b/;
const fmt = (n: number, unit: string) => `${unit === "s" || unit === "MB" ? n.toFixed(1) : Math.round(n)} ${unit}`;

/** "typical 4.0 s, worst 14.7 s" when the same bug has different numbers on different pages. */
function spreadTitle(g: IssueGroup): string | null {
  const vals = g.items.map((f) => NUM_UNIT.exec(f.title)).filter((m): m is RegExpExecArray => Boolean(m));
  if (vals.length < 2) return null;
  const unit = vals[0][2];
  const nums = vals.filter((m) => m[2] === unit).map((m) => Number(m[1])).sort((a, b) => a - b);
  if (nums[0] === nums[nums.length - 1]) return null;
  const typical = nums[Math.floor(nums.length / 2)];
  const worst = unit === "fps" ? nums[0] : nums[nums.length - 1];
  return g.first.title.replace(NUM_UNIT, `typical ${fmt(typical, unit)}, worst ${fmt(worst, unit)}`);
}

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
  /** Only when the test knows what should happen (never a generic sentence). */
  expected?: string;
  /** What the test saw, with the real values. */
  actual: string;
  /** The real values or elements found, plain (first lines of the evidence). */
  found?: string;
  /** The same element on most pages: part of the site template, so one fix fixes every page. */
  template?: boolean;
  screenshot?: string;
  /** "bug" when the picture shows the bug itself, "page" when it shows the page it was found on. */
  screenshotKind?: "bug" | "page";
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

const view = (f: Finding) => (/phone|mobile|tap|small screen|390/i.test(`${f.title} ${f.rule}`) ? "phone" : /tablet/i.test(`${f.title} ${f.rule}`) ? "tablet" : "desktop");

/** The steps to see the bug: the tester's own when it has them, else open the page and check the element found. */
function stepsOf(g: IssueGroup, found: string | undefined): string[] {
  if (g.first.steps?.length) return g.first.steps;
  const v = view(g.first);
  const open = `Open ${g.pages[0]}${v === "phone" ? " on a phone (or Chrome DevTools at 390 pixels wide)" : v === "tablet" ? " on a tablet (or 820 pixels wide)" : ""}`;
  const first = found?.split("\n")[0];
  if (first) return [open, `Check ${first.length > 160 ? `${first.slice(0, 157)}...` : first}`];
  return [open, `Check the page for: ${plainText(g.first.title).replace(/\.$/, "")}`];
}

/** The picture for the bug: its own screenshot, else the page where it was found at the right size. */
function pictureOf(g: IssueGroup, pages: PageResult[] = []): { file?: string; kind?: "bug" | "page" } {
  const own = g.items.find((f) => f.screenshot)?.screenshot;
  if (own) return { file: own, kind: "bug" };
  const p = pages.find((x) => x.url === g.pages[0]) ?? pages.find((x) => g.pages.includes(x.url));
  if (!p) return {};
  const v = view(g.first);
  const file = (v === "phone" ? p.mobileScreenshot : v === "tablet" ? p.tabletScreenshot : undefined) ?? p.screenshot;
  return file ? { file, kind: "page" } : {};
}

/** Same evidence on most pages: one element in the site template, not a bug per page. */
function isTemplate(g: IssueGroup): boolean {
  if (g.pages.length < 5) return false;
  const counts = new Map<string, number>();
  for (const f of g.items) {
    const k = (f.evidence ?? f.title).split("\n")[0].replace(/\d+/g, "#");
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return Math.max(...counts.values()) >= g.items.length * 0.8;
}

export function bugOf(g: IssueGroup, issue?: Issue, runId?: string, pages?: PageResult[], change?: BugChange): Bug {
  const f: Finding = g.first;
  const fix = fixFor(f);
  const detail = plainText(f.detail);
  const found = f.evidence ? plainText(f.evidence).split("\n").slice(0, 4).join("\n") : undefined;
  const template = isTemplate(g);
  const pic = pictureOf(g, pages);
  let ch = change;
  if (!ch && issue && runId) {
    if (issue.history.some((h) => h.runId === runId && h.type === "regression")) ch = "came-back";
    else if (issue.firstSeenRunId === runId) ch = "new";
    else ch = "still";
  }
  const title = plainText(spreadTitle(g) ?? f.title);
  const where = g.pages.length > 1 ? ` Seen on ${g.pages.length} pages${template ? " (the same element each time: it is in the site template, so one fix fixes them all)" : ""}.` : "";
  return {
    key: g.key,
    ref: issue?.key,
    issueId: issue?.id,
    title,
    severity: g.severity as Bug["severity"],
    priority: priorityOf(g),
    category: f.category,
    pages: g.pages,
    why: firstSentence(detail),
    steps: stepsOf(g, found),
    expected: f.expected ?? expectedFor(g.key, f.rule),
    actual: f.actual ?? `${found ? found.split("\n")[0] : firstSentence(detail)}${where}`,
    found,
    template,
    screenshot: pic.file,
    screenshotKind: pic.kind,
    fix: FAMILY_FIX[g.key] ?? plainText(fix.steps),
    effort: fix.effort,
    quickWin: fix.effort === "minutes",
    confidence: f.confidence,
    change: ch,
  };
}

/**
 * New, still open or came back, by matching each bug's key against earlier tests of the same site
 * (whatever project they ran in), and the bugs fixed since the last one.
 */
export function compareRuns(current: Pick<Run, "result">, earlier: Pick<Run, "result">[]): { change: Map<string, BugChange>; fixed: { key: string; title: string }[]; counts: { new: number; still: number; cameBack: number; fixed: number } } | null {
  if (!earlier.length || !current.result) return null;
  const keysOf = (r: Pick<Run, "result">) => new Map(groupFindings((r.result?.findings ?? []).filter((f) => f.severity !== "info")).map((g) => [g.key, g.first.title] as const));
  const now = keysOf(current);
  const last = keysOf(earlier[0]);
  const older = new Set(earlier.slice(1).flatMap((r) => [...keysOf(r).keys()]));
  const change = new Map<string, BugChange>();
  for (const k of now.keys()) change.set(k, last.has(k) ? "still" : older.has(k) ? "came-back" : "new");
  const fixed = [...last.entries()].filter(([k]) => !now.has(k)).map(([key, title]) => ({ key, title: plainText(title) }));
  const counts = { new: 0, still: 0, cameBack: 0, fixed: fixed.length };
  for (const c of change.values()) c === "new" ? counts.new++ : c === "still" ? counts.still++ : counts.cameBack++;
  return { change, fixed, counts };
}

/** The keys a person marked as a false alarm in this project. */
export function falseAlarms(issues: Issue[]): Set<string> {
  return new Set(issues.filter((i) => i.status === "false_alarm").map((i) => i.fingerprint));
}

/** Every bug of a test, worst first, without false alarms and info notes. */
export function bugList(run: Pick<Run, "id" | "result">, issues: Issue[] = [], earlier: Pick<Run, "result">[] = []): Bug[] {
  const hidden = falseAlarms(issues);
  const byKey = new Map(issues.map((i) => [i.fingerprint, i]));
  const cmp = compareRuns(run, earlier);
  const groups = groupFindings((run.result?.findings ?? []).filter((f) => f.severity !== "info")).filter((g) => !hidden.has(g.key));
  return groups
    .map((g) => bugOf(g, byKey.get(g.key), run.id, run.result?.pages, cmp?.change.get(g.key)))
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
    [`Severity: ${SEV_WORD[b.severity]} (${b.priority})`, b.why, "", "Steps:", ...b.steps.map((s, i) => `${i + 1}. ${s}`), "", ...(b.expected ? [`Expected: ${b.expected}`] : []), `Actual: ${b.actual}`, ...(b.found ? [`Found: ${b.found}`] : []), "", `Pages: ${b.pages.join(" ")}`, "", `How to fix: ${b.fix}`].join("\n"),
    PRIORITY_JIRA[b.priority],
    SEV_WORD[b.severity],
    [CATEGORY_NAME[b.category].toLowerCase(), "glv-test", ...(b.quickWin ? ["quick-win"] : [])].join(" "),
    b.pages.join(" "),
    b.steps.join(" / "),
    b.expected ?? "",
    b.actual,
    b.fix,
    b.quickWin ? "yes" : "",
    b.change ?? "",
    b.key,
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/**
 * The scores as the client should see them: bugs marked as a false alarm no longer count, so a
 * false Critical stops capping the score. Same rules as the test's own scoring.
 */
export function effectiveScore(run: Pick<Run, "result">, issues: Issue[] = []): { overall: number; scores: Partial<Record<Category, number>>; cap?: { score: number; by: string[] } } {
  const r = run.result!;
  const hidden = falseAlarms(issues);
  if (!hidden.size || !r.findings.some((f) => hidden.has(issueKey(f)))) return { overall: r.overallScore, scores: r.scores, cap: r.cap };
  const s = scoreFindings(r.findings.filter((f) => !hidden.has(issueKey(f))), r.pages.length, Object.keys(r.scores) as Category[], r.agentStats ?? []);
  return { overall: s.overallScore, scores: s.scores, cap: s.cap };
}

/** Areas scored while some of their checks could not run: the score is "partial". */
export function partialAreas(r: Pick<NonNullable<Run["result"]>, "agentStats" | "tools">): Set<Category> {
  return new Set((r.agentStats ?? []).filter((x) => x.untested && x.category).map((x) => x.category as Category));
}
