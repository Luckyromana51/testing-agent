import { resultScopeKey } from "./scope.js";
import { createHash } from "node:crypto";
import { CHECKS_VERSION, correctionFor } from "./corrections.js";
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
  /** Round 7: the pages it was seen on (pageKey) and the checks that saw it, to know whether a later test looked again. */
  pages?: string[];
  agents?: string[];
}

export interface SiteSnapshot {
  runId: string;
  at: string;
  host: string;
  product: string;
  bugs: BugSnap[];
  /** The overall score shown for that test (for the score trend line). Older snapshots have none. */
  score?: number;
  /** Round 7: the pages this test opened (pageKey) and the checks that ran, so a bug on a page it did not open is "Not re-tested". */
  pages?: string[];
  agents?: string[];
  /** false when the sign-in failed in that test (its signed-in pages were not tested). */
  signedIn?: boolean;
  /** Round 10: the version of the tool's checks that ran (corrections.ts). Older snapshots have none. */
  checks?: number;
  /** Round 12 (Lucky 3): the test's scope key; the score trend compares only tests with the same one. */
  scope?: string;
}

/**
 * A page's identity across tests: host, path and a hash route (#/attendance), without the query,
 * a trailing slash or an in-page anchor (/#home is the home page, Lucky round 7).
 */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    const hash = /^#!?\//.test(u.hash) ? u.hash.replace(/\/+$/, "") : "";
    return `${u.host.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "") || "/"}${hash}`.toLowerCase();
  } catch {
    return url;
  }
}

/** What one test looked at: its pages and the checks that ran. Undefined parts mean "unknown" (older tests). */
export interface Tested {
  pages?: Set<string>;
  agents?: Set<string>;
}

/** The address of a sign-in page. */
const SIGN_IN_PAGE = /(^|\/)(log-?in|sign-?in|auth|session|account\/login|wp-login\.php)(\/|$|\.)/i;

/** The pages and checks of a test's result. */
export function testedOf(r: Pick<NonNullable<Run["result"]>, "pages" | "agentStats" | "tools">): Tested {
  const pages = new Set<string>();
  for (const p of r.pages ?? []) {
    if (p.error || p.skipped || p.blocked || p.status === null || (p.status ?? 0) >= 400) continue;
    pages.add(pageKey(p.url));
    // Round 7 (Lucky): a page that sent the test to the sign-in page (a failed sign-in, a session
    // that ended) was not tested; a page that moved (/old to /new) was.
    if (p.redirectedFrom && !SIGN_IN_PAGE.test(new URL(p.url, "http://x").pathname)) pages.add(pageKey(p.redirectedFrom));
  }
  const agents = new Set<string>();
  for (const a of r.agentStats ?? []) if (!a.untested && !a.skipped) agents.add(a.id);
  for (const t of r.tools ?? []) if (t.status === "done") agents.add(`tool.${t.id}`);
  return { pages: r.pages ? pages : undefined, agents: r.agentStats ? agents : undefined };
}

/** Whether a test looked again where the bug was: one of its checks ran, and one of its pages was opened. */
export function lookedAgain(t: Tested | undefined, b: Pick<BugSnap, "pages" | "agents">): boolean {
  if (!t) return true;
  if (t.agents && b.agents?.length && !b.agents.some((a) => t.agents!.has(a))) return false;
  if (t.pages && b.pages?.length && !b.pages.some((p) => t.pages!.has(p))) return false;
  return true;
}

/** How many clean tests in a row (that looked again) before a missing bug counts as fixed. */
export const FIXED_AFTER = 2;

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
  const agents = [...new Set(g.items.map((i) => i.agent).filter(Boolean) as string[])];
  return { id: bugId(g), key: g.key, title: g.first.title, severity: g.severity as BugSnap["severity"], rules: ruleKeys(g.items), pages: [...new Set(g.pages.map(pageKey))].slice(0, 30), ...(agents.length ? { agents } : {}) };
}

/** The bugs of a finished test, as kept in the site's history. */
export function snapshotOf(run: Pick<Run, "id" | "url" | "createdAt" | "product" | "result">): SiteSnapshot | null {
  if (!run.result) return null;
  const host = siteHost(run.result.startUrl ?? run.url);
  if (!host) return null;
  const groups = groupFindings(run.result.findings.filter((f) => f.severity !== "info" && f.rule !== "check-error"));
  const t = testedOf(run.result);
  return {
    runId: run.id,
    at: run.createdAt,
    host,
    product: run.product ?? "website",
    bugs: groups.map(snapOf),
    score: run.result.overallScore,
    ...(t.pages ? { pages: [...t.pages].slice(0, 2000) } : {}),
    ...(t.agents ? { agents: [...t.agents] } : {}),
    ...(run.result.signIn ? { signedIn: run.result.signIn.ok } : {}),
    checks: run.result.checksVersion ?? CHECKS_VERSION,
    scope: resultScopeKey(run.result),
  };
}

const testedOfSnap = (s: SiteSnapshot): Tested => ({ pages: s.pages ? new Set(s.pages) : undefined, agents: s.agents ? new Set(s.agents) : undefined });

export type BugChange = "new" | "came-back" | "still";

export interface HistoryCompare {
  /** By the bug's grouping key in the current test. */
  change: Map<string, BugChange>;
  fixed: { id: string; key: string; title: string }[];
  /** Bugs a person marked as a false alarm, found in this test or the last one: shown as "False alarm", never "Fixed". */
  falseAlarm: { id: string; key: string; title: string }[];
  /** Bugs of the last test that this test could not confirm either way ("Needs manual check"): not "Fixed". */
  unsure: { id: string; key: string; title: string }[];
  /** Round 7: not found in this test, but only once: "Fixed" needs a second clean test. */
  notFound: { id: string; key: string; title: string }[];
  /** Round 7: this test did not open the bug's page or run its check (a failed sign-in, a smaller test): never "Fixed". */
  notRetested: { id: string; key: string; title: string }[];
  /**
   * Round 10: gone because the tool's check was corrected since that test (a false alarm of an
   * older version, corrections.ts): "Removed (false alarm)", never "Fixed".
   */
  corrected: { id: string; key: string; title: string; what: string }[];
  counts: { new: number; newPage: number; still: number; cameBack: number; fixed: number; notFound: number; notRetested: number; falseAlarms: number; unsure: number; corrected: number };
  /** How many earlier tests of the site were compared. */
  runs: number;
  /** By the bug's grouping key: how many tests in a row (this one included) the bug has been open. */
  age: Map<string, number>;
  /** Round 12 (Lucky 3): keys of new bugs whose pages no earlier test opened ("New (page tested for the first time)"). */
  firstTime: Set<string>;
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
 * false alarms ("Removed"). `unsure` holds the rule@template of this test's "Needs manual check"
 * items: a bug of the last test that this test could not confirm is not "Fixed".
 *
 * Round 7 (Lucky): a test that did not open a bug's page (a failed sign-in tested 2 pages of 20)
 * says "Not re-tested", never "Fixed" or "Came back"; "Fixed" needs 2 clean tests in a row that
 * looked again (after 1 it says "Not found this time"); "Came back" means found again after it
 * was fixed that way, judged only against tests that opened its page. `tested` is what this test
 * looked at.
 */
export function compareHistory(current: BugSnap[], earlier: SiteSnapshot[], hidden: Set<string> = new Set(), unsure: Set<string> = new Set(), tested?: Tested, checks: number = CHECKS_VERSION, nowInfo: Map<string, string> = new Map()): HistoryCompare | null {
  if (!earlier.length) return null;
  const cur = current.filter((b) => !hiddenBy(hidden, b));
  const snaps = earlier.map((s) => ({ bugs: s.bugs.filter((b) => !hiddenBy(hidden, b)), tested: testedOfSnap(s), checks: s.checks }));
  // rule@template keys that belong to only one current bug, so the fallback match is never a guess.
  const owners = new Map<string, number>();
  for (const b of cur) for (const r of b.rules) owners.set(r, (owners.get(r) ?? 0) + 1);
  const unique = new Set([...owners.entries()].filter(([, n]) => n === 1).map(([r]) => r));
  const change = new Map<string, BugChange>();
  const age = new Map<string, number>();
  const firstTime = new Set<string>();
  const matchedIds = new Set<string>();
  for (const b of cur) {
    let clean = 0;
    let c: BugChange = "new";
    let n = 1;
    let streak = true;
    for (const e of snaps) {
      const m = matches(b, unique, e.bugs);
      for (const x of m) matchedIds.add(x.id);
      if (m.length) {
        if (c === "new") c = clean >= FIXED_AFTER ? "came-back" : "still";
        if (streak) n++;
        continue;
      }
      if (lookedAgain(e.tested, b)) {
        if (c === "new") clean++;
        streak = false;
      }
    }
    change.set(b.key, c);
    age.set(b.key, n);
    // Round 12 (Lucky 3): a new bug on pages no earlier test opened is new because the page is new to the test.
    if (c === "new" && b.pages?.length && snaps.every((e) => e.tested.pages && !b.pages!.some((p) => e.tested.pages!.has(p)))) firstTime.add(b.key);
  }
  const brief = (b: BugSnap) => ({ id: b.id, key: b.key, title: b.title });
  const fixed: BugSnap[] = [];
  const notFound: BugSnap[] = [];
  const notRetested: BugSnap[] = [];
  const notSure: BugSnap[] = [];
  const corrected: (BugSnap & { what: string })[] = [];
  const done = new Set<string>();
  snaps.forEach((e, k) => {
    for (const b of e.bugs) {
      if (done.has(b.id) || matchedIds.has(b.id)) continue;
      done.add(b.id);
      // The same bug under an older wording, already counted from a newer test.
      if (snaps.slice(0, k).some((x) => x.bugs.some((o) => o.key === b.key))) continue;
      // Clean tests between its newest sighting and this one, that looked again.
      const cleanBefore = snaps.slice(0, k).filter((x) => lookedAgain(x.tested, b)).length;
      if (cleanBefore >= FIXED_AFTER) continue; // fixed in an earlier test already
      // Still in this test's "Needs manual check": not settled either way.
      if (b.rules.some((r) => unsure.has(bareRuleKey(r)))) {
        notSure.push(b);
        continue;
      }
      // Round 10: its check was corrected since that test, so it was a false alarm, not fixed.
      const fix = correctionFor(b.rules, e.checks, checks);
      // Round 12 again: still found, but now shown as information (a showcase's search advice, a
      // gallery's menu checks): nothing was fixed on the site, so it is not "Fixed".
      const info = nowInfo.get(b.key);
      if (info) corrected.push({ ...b, what: info });
      else if (fix) corrected.push({ ...b, what: fix.what });
      else if (!lookedAgain(tested, b)) notRetested.push(b);
      else if (cleanBefore + 1 >= FIXED_AFTER) fixed.push(b);
      else notFound.push(b);
    }
  });
  const marked = new Map<string, BugSnap>();
  for (const b of [...current, ...earlier[0].bugs]) if (hiddenBy(hidden, b) && !marked.has(b.id)) marked.set(b.id, b);
  const falseAlarm = [...marked.values()].map(brief);
  const counts = { new: 0, newPage: firstTime.size, still: 0, cameBack: 0, fixed: fixed.length, notFound: notFound.length, notRetested: notRetested.length, falseAlarms: falseAlarm.length, unsure: notSure.length, corrected: corrected.length };
  for (const c of change.values()) c === "new" ? counts.new++ : c === "still" ? counts.still++ : counts.cameBack++;
  return { change, fixed: fixed.map(brief), falseAlarm, unsure: notSure.map(brief), notFound: notFound.map(brief), notRetested: notRetested.map(brief), corrected: corrected.map((b) => ({ ...brief(b), what: b.what })), counts, runs: earlier.length, age, firstTime };
}
