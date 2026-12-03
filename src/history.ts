import { createHash } from "node:crypto";
import { groupFindings, issueKey, type IssueGroup } from "./group.js";
import type { Finding, Run, Severity } from "./types.js";

/*
 * Run history (Lucky, December 2026): each bug gets a stable ID made from what it is (the rule, or
 * the family of rules that see the same root cause), where it is (the page template: /insights/*,
 * the home page, or site-wide) and which element it is on. Bugs are matched against earlier tests
 * of the same site by that ID, and when the wording or grouping of a check changed between
 * versions, by the rules and templates behind it, so an unchanged site never reads "31 new".
 *
 * Each finished test keeps a small snapshot of its bugs (IDs, titles and rules, no page content),
 * which stays when the project or the test is deleted, so the history of a site is never lost.
 */

export interface BugSnap {
  /** The stable bug ID (B-1A2B3C). */
  id: string;
  /** The grouping key of the version that made the snapshot. */
  key: string;
  title: string;
  severity: Exclude<Severity, "info">;
  /** rule@template for every finding behind the bug: the fallback match across versions. */
  rules: string[];
}

export interface SiteSnapshot {
  runId: string;
  at: string;
  host: string;
  product: string;
  bugs: BugSnap[];
  /** The overall score shown for that test (for the score trend line). Older snapshots have none. */
  score?: number;
}

/** The page template of an address: "/" for the home page, "/contact", or "/insights/*" for pages under a section. */
export function templateOf(url: string): string {
  try {
    const u = new URL(url);
    const parts = u.pathname.split("/").filter(Boolean);
    if (!parts.length) return "/";
    const first = parts[0].toLowerCase().replace(/\d+/g, "#");
    return parts.length === 1 ? `/${first}` : `/${first}/*`;
  } catch {
    return url.replace(/\d+/g, "#").slice(0, 80);
  }
}

/** The host of a site, without www, to find earlier tests of the same site. */
export function siteHost(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

/** Rules whose findings are told apart by their title (the AI tester, journeys, the AI review). */
const BY_TITLE = /^(ux:|ai-tester:|ai:|journey:|tester:|custom:|manual:|dpdp:|privacy:|dark:)/;

/** A CSS-like element name in the evidence: p.sales-privacy, button#send, a.menu-link. */
const ELEMENT = /\b([a-z][a-z0-9-]*(?:[#.][a-z_][\w-]*)+)/i;

function elementOf(g: IssueGroup): string {
  const counts = new Map<string, number>();
  for (const f of g.items) {
    const m = ELEMENT.exec((f.evidence ?? "").split("\n")[0]);
    if (m) {
      const el = m[1].toLowerCase().replace(/\d+/g, "#");
      counts.set(el, (counts.get(el) ?? 0) + 1);
    }
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  // Only an element seen on at least half of the findings names the bug.
  return best && best[1] >= g.items.length / 2 ? best[0] : "";
}

/** "site-wide" when the bug is on pages of more than one template, else that template. */
export function templateOfGroup(g: Pick<IssueGroup, "pages">): string {
  const t = new Set(g.pages.map(templateOf));
  return t.size === 1 ? [...t][0] : "site-wide";
}

/** What the bug is, without where: the family, or the rule (with its title for checks told apart by title). */
function rootOf(g: IssueGroup): string {
  if (g.key.startsWith("family:")) return g.key;
  return BY_TITLE.test(g.first.rule) ? issueKey(g.first) : g.first.rule;
}

/** The stable ID of a bug: a short fingerprint of its rule, page template and element. */
export function bugId(g: IssueGroup): string {
  const h = createHash("sha1").update(`${rootOf(g)}|${templateOfGroup(g)}|${elementOf(g)}`).digest("hex");
  return `B-${h.slice(0, 6).toUpperCase()}`;
}

/** rule@template of one finding (with its title for checks told apart by title): the fallback match across versions. */
export const ruleKeyOf = (f: Pick<Finding, "rule" | "title" | "pageUrl">) => `${BY_TITLE.test(f.rule) ? issueKey(f) : f.rule}@${templateOf(f.pageUrl)}`;
const ruleKeys = (items: Finding[]) => [...new Set(items.map(ruleKeyOf))];
/** The rule@template keys of a bug. */
export const rulesOfGroup = (g: Pick<IssueGroup, "items">) => ruleKeys(g.items);
/** "rule@template" of a rule key, without the title words of checks told apart by title. */
export function bareRuleKey(k: string): string {
  const at = k.lastIndexOf("@");
  const head = at < 0 ? k : k.slice(0, at);
  return `${head.split("|")[0]}@${at < 0 ? "" : k.slice(at + 1)}`;
}

/**
 * The false alarms of a project (Lucky, round 6: "remembers the rule, page and reason"): by the bug's
 * key, and by the rule and page template it was marked on, so a false alarm stays hidden when the
 * wording of a check changes between versions. It is still a Set of keys, for older callers.
 */
export class FalseAlarmSet extends Set<string> {
  readonly rules = new Set<string>();
  constructor(marks: { key: string; rules?: string[] }[] = []) {
    super(marks.map((m) => m.key));
    for (const m of marks) for (const r of m.rules ?? []) this.rules.add(r);
  }
  /** Marked by its key, or every rule@template behind it was marked. */
  hides(b: { key: string; rules?: string[] }): boolean {
    return this.has(b.key) || Boolean(b.rules?.length && b.rules.every((r) => this.rules.has(r)));
  }
  /** One finding: its bug's key was marked, or its rule on its page template was. */
  hidesFinding(f: Pick<Finding, "rule" | "title" | "pageUrl">, key: string): boolean {
    return this.has(key) || this.rules.has(ruleKeyOf(f));
  }
}
const hiddenBy = (hidden: Set<string>, b: { key: string; rules?: string[] }) => (hidden instanceof FalseAlarmSet ? hidden.hides(b) : hidden.has(b.key));

export function snapOf(g: IssueGroup): BugSnap {
  return { id: bugId(g), key: g.key, title: g.first.title, severity: g.severity as BugSnap["severity"], rules: ruleKeys(g.items) };
}

/** The bugs of a finished test, as kept in the site's history. */
export function snapshotOf(run: Pick<Run, "id" | "url" | "createdAt" | "product" | "result">): SiteSnapshot | null {
  if (!run.result) return null;
  const host = siteHost(run.result.startUrl ?? run.url);
  if (!host) return null;
  const groups = groupFindings(run.result.findings.filter((f) => f.severity !== "info" && f.rule !== "check-error"));
  return { runId: run.id, at: run.createdAt, host, product: run.product ?? "website", bugs: groups.map(snapOf), score: run.result.overallScore };
}

export type BugChange = "new" | "came-back" | "still";

export interface HistoryCompare {
  /** By the bug's grouping key in the current test. */
  change: Map<string, BugChange>;
  fixed: { id: string; key: string; title: string }[];
  /** Bugs a person marked as a false alarm, found in this test or the last one: shown as "False alarm", never "Fixed". */
  falseAlarm: { id: string; key: string; title: string }[];
  /** Bugs of the last test that this test could not confirm either way ("Needs manual check"): not "Fixed". */
  unsure: { id: string; key: string; title: string }[];
  counts: { new: number; still: number; cameBack: number; fixed: number; falseAlarms: number; unsure: number };
  /** How many earlier tests of the site were compared. */
  runs: number;
  /** By the bug's grouping key: how many tests in a row (this one included) the bug has been open. */
  age: Map<string, number>;
}

/** The earlier bugs one current bug is the same as: same ID, same key, or (when unambiguous) the same rules on the same templates. */
function matches(cur: BugSnap, curUnique: Set<string>, earlier: BugSnap[]): BugSnap[] {
  const byId = earlier.filter((e) => e.id === cur.id);
  if (byId.length) return byId;
  const byKey = earlier.filter((e) => e.key === cur.key && e.rules.some((r) => cur.rules.some((c) => c.split("@")[1] === r.split("@")[1])));
  if (byKey.length) return byKey;
  // Across versions: a check's wording or grouping changed, but the rules on the same templates did not.
  const mine = cur.rules.filter((r) => curUnique.has(r));
  return mine.length ? earlier.filter((e) => e.rules.some((r) => mine.includes(r))) : [];
}

/**
 * New, still open, came back and fixed, compared with earlier tests of the same site (newest
 * first). Bugs whose key is in `hidden` (false alarms) are left out on both sides, and listed as
 * false alarms. `unsure` holds the rule@template of this test's "Needs manual check" items: a bug of
 * the last test that this test could not confirm is not "Fixed".
 */
export function compareHistory(current: BugSnap[], earlier: SiteSnapshot[], hidden: Set<string> = new Set(), unsure: Set<string> = new Set()): HistoryCompare | null {
  if (!earlier.length) return null;
  const cur = current.filter((b) => !hiddenBy(hidden, b));
  const last = earlier[0].bugs.filter((b) => !hiddenBy(hidden, b));
  const older = earlier.slice(1).flatMap((s) => s.bugs.filter((b) => !hiddenBy(hidden, b)));
  // rule@template keys that belong to only one current bug, so the fallback match is never a guess.
  const owners = new Map<string, number>();
  for (const b of cur) for (const r of b.rules) owners.set(r, (owners.get(r) ?? 0) + 1);
  const unique = new Set([...owners.entries()].filter(([, n]) => n === 1).map(([r]) => r));
  const change = new Map<string, BugChange>();
  const seenLast = new Set<BugSnap>();
  for (const b of cur) {
    const inLast = matches(b, unique, last);
    for (const m of inLast) seenLast.add(m);
    change.set(b.key, inLast.length ? "still" : matches(b, unique, older).length ? "came-back" : "new");
  }
  // Bug age: this test, plus each earlier test in a row (newest first) that had the same bug.
  const age = new Map<string, number>();
  for (const b of cur) {
    let n = 1;
    for (const snap of earlier) {
      if (!matches(b, unique, snap.bugs.filter((x) => !hiddenBy(hidden, x))).length) break;
      n++;
    }
    age.set(b.key, n);
  }
  const brief = (b: BugSnap) => ({ id: b.id, key: b.key, title: b.title });
  const gone = last.filter((b) => !seenLast.has(b));
  const notSure = gone.filter((b) => b.rules.some((r) => unsure.has(bareRuleKey(r))));
  const fixed = gone.filter((b) => !notSure.includes(b)).map(brief);
  const marked = new Map<string, BugSnap>();
  for (const b of [...current, ...earlier[0].bugs]) if (hiddenBy(hidden, b) && !marked.has(b.id)) marked.set(b.id, b);
  const falseAlarm = [...marked.values()].map(brief);
  const counts = { new: 0, still: 0, cameBack: 0, fixed: fixed.length, falseAlarms: falseAlarm.length, unsure: notSure.length };
  for (const c of change.values()) c === "new" ? counts.new++ : c === "still" ? counts.still++ : counts.cameBack++;
  return { change, fixed, falseAlarm, unsure: notSure.map(brief), counts, runs: earlier.length, age };
}
