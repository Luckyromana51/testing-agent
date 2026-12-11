import type { Bug } from "./bugs.js";

/*
 * Round 7 (Lucky, item 18): "compare the tool with one human tester on the same sites". A person
 * pastes the bug list a human tester wrote for the same site (one bug per line, with the page
 * when they have it), and the report shows which bugs both found, which only the human found
 * (the tool missed them) and which only the tool found. The match is by meaning, not exact words:
 * the same topic (a missing alt text, a broken link, slow loading...) on the same page.
 */

export interface HumanBug {
  /** The tester's own words. */
  text: string;
  /** The page they named (a full address or a path), when they gave one. */
  page?: string;
  /**
   * Round 10 (Lucky: "a known-bug test site with an answer key"): a line that starts with "Not a
   * bug:" (or "OK:", "Good:") is a known-good case the tool must NOT report. A tool bug that
   * matches it is a false alarm.
   */
  good?: boolean;
}

/** Round 10: whose list it is. "key" is the answer key of a known-bug test site. */
export type ListKind = "human" | "key";

export interface HumanList {
  tester: string;
  at: string;
  by?: string;
  kind?: ListKind;
  bugs: HumanBug[];
}

export interface HumanCompare {
  tester: string;
  at: string;
  by?: string;
  kind: ListKind;
  /** Found by both: the human's line and the tool's bug it matched. */
  both: { human: HumanBug; bug: { id: string; title: string; severity: string } }[];
  /** Only the human found it: the tool missed it. */
  onlyHuman: HumanBug[];
  /** Only the tool found it: the human did not list it (an extra find, or a false alarm to check). */
  onlyTool: { id: string; title: string; severity: string }[];
  /** Round 10: tool bugs that match a "Not a bug:" line: false alarms for certain. */
  falseAlarms: { human: HumanBug; bug: { id: string; title: string; severity: string } }[];
  /** human: the real bug lines (not the "Not a bug:" ones); good: the "Not a bug:" lines. */
  counts: { human: number; good: number; tool: number; both: number; onlyHuman: number; onlyTool: number; falseAlarms: number };
}

const GOOD_RE = /^(not a bug|no bug|ok|good|known[- ]good|should pass|false alarm)\s*[:|]\s*/i;

const MAX_LINES = 300;

/** One bug per line; bullets, numbers and a leading severity word are dropped; an address or a /path is the page. */
export function parseHumanList(text: string): HumanBug[] {
  const out: HumanBug[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim().replace(/^([-*•·>]|\d{1,3}[.)]|\[[ x]\])\s*/i, "").trim();
    const good = GOOD_RE.test(line);
    if (good) line = line.replace(GOOD_RE, "").trim();
    line = line.replace(/^(critical|high|medium|low|minor|major|blocker)\s*[:\-–|]\s*/i, "").trim();
    if (line.replace(/[^a-z0-9]/gi, "").length < 3) continue;
    const url = line.match(/https?:\/\/[^\s,;|)]+/i)?.[0];
    const path = url ? undefined : line.match(/(?:^|\s|\()(\/[a-z0-9][\w\-./#%?=&]*)/i)?.[1];
    const page = (url ?? path)?.replace(/[.,;:]+$/, "");
    const words = (page ? line.replace(page, " ") : line).replace(/\s+(on|at|in)\s*[:\-–]?\s*$/i, "").replace(/\s*[|,;:\-–]\s*$/, "").replace(/\s+/g, " ").trim();
    out.push({ text: (words || line).slice(0, 300), ...(page ? { page: page.slice(0, 300) } : {}), ...(good ? { good: true } : {}) });
    if (out.length >= MAX_LINES) break;
  }
  return out;
}

/** Topics a tester and the tool name with different words. */
const TOPICS: [string, RegExp][] = [
  ["alt", /\b(alt|alternative text|image description|img|images?|pictures?|photos?)\b/i],
  ["contrast", /\b(contrast|faint|hard to read|light grey|light gray|colou?r)\b/i],
  ["broken-link", /\b(broken|dead|404|not found|does not exist|doesn't exist|missing page)\b/i],
  ["link", /\b(links?|href|url)\b/i],
  ["slow", /\b(slow|speed|load(s|ing)?|lcp|performance|seconds|takes long|lag)\b/i],
  ["overlap", /\b(overlap(s|ping)?|on top of|over the|drawn over|covers?|covered|behind|hidden under|under the)\b/i],
  ["cut", /\b(cut( off)?|cut-off|truncated|clipped|cropped|chopped)\b/i],
  ["form", /\b(forms?|fields?|inputs?|text ?box|labels?|name attribute|unnamed)\b/i],
  ["js", /\b(javascript|js|console|script|exception|uncaught|typeerror)\b/i],
  ["error", /\b(errors?|crash(es)?|fails?|failed|broken)\b/i],
  ["spam", /\b(spam|injected|hidden links?|seo spam|casino|viagra|hacked)\b/i],
  ["timer", /\b(countdown|timer|fake|urgency|resets?|starts again)\b/i],
  ["login", /\b(log ?in|sign ?in|password|credentials?|sign-in|signin)\b/i],
  ["menu", /\b(menu|navigation|nav|hamburger|drawer)\b/i],
  ["mobile", /\b(mobile|phone|responsive|small screen|iphone|android)\b/i],
  ["consent", /\b(agree|consent|tick ?box|check ?box|terms|accept)\b/i],
  ["header", /\b(csp|hsts|security headers?|x-frame|clickjacking|nosniff|cookie|httponly|secure flag)\b/i],
  ["seo", /\b(seo|meta description|title tag|canonical|h1|heading|sitemap|robots)\b/i],
  ["button", /\b(buttons?|cta|click(s|ing)?|tap)\b/i],
  ["video", /\b(videos?|play(s|ing)?|player)\b/i],
  ["email", /\b(e-?mails?|otp|one-time code|verification code|inbox)\b/i],
  ["search", /\b(search|filter|sort)\b/i],
  // Round 9: file tools ("the merge tool leaves out a file" against "Merge PDF files: ... failed").
  ["file-tool", /\b(merge[sd]?|convert(s|ed|ing|er)?|conversion|upload(s|ed|ing)?|download(s|ed|ing)?|pdfs?|files?)\b/i],
];

const STOP = new Set("the a an and or of on in at to is are was were be been it its this that with for from by as not no does do did has have had page site when after before there their they them should can could would will just very only also some any".split(" "));

const stem = (w: string) => w.replace(/(ing|ed|es|s)$/i, "");
const wordsOf = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w)).map(stem));
const topicsOf = (s: string) => new Set(TOPICS.filter(([, re]) => re.test(s)).map(([t]) => t));

/** The path of an address, or the path as given ("/contact"), lower case, without a trailing slash. */
function pathOf(p: string): string {
  let path = p;
  try {
    path = new URL(p).pathname;
  } catch {
    path = p.split(/[?#]/)[0];
  }
  return (path.replace(/\/+$/, "") || "/").toLowerCase();
}

function bugText(b: Bug): string {
  // The grouping key holds the rule (axe:image-alt, ui:text-cut-off...): its words help the match.
  return `${b.title} ${b.key.split("|")[0].replace(/[:_\-]/g, " ")} ${b.category} ${b.actual ?? ""}`;
}

/** The pages a bug was linked from ("Linked from https://site/broken."), for a broken link the tool reports on its target. */
function linkedFrom(b: Bug): string[] {
  return [...`${b.why ?? ""} ${(b.steps ?? []).join(" ")} ${b.actual ?? ""}`.matchAll(/Linked from (the home page|\S+)/g)].map((m) => (m[1] === "the home page" ? "/" : pathOf(m[1].replace(/[.,;:)]+$/, ""))));
}

/** How alike a human's line and a tool's bug are: 0 is not the same bug. */
export function similarity(h: HumanBug, b: Bug): number {
  if (h.page) {
    const want = pathOf(h.page);
    // Round 9: a human names the page with the broken link; the tool names the page it leads to.
    if (!b.pages.some((p) => pathOf(p) === want) && !linkedFrom(b).includes(want)) return 0;
  }
  const text = bugText(b);
  const [ht, bt] = [topicsOf(h.text), topicsOf(text)];
  // "link" and "error" alone are too common to make two bugs the same.
  const sharedTopics = [...ht].filter((t) => bt.has(t) && t !== "link" && t !== "error").length;
  const [hw, bw] = [wordsOf(h.text), wordsOf(text)];
  const sharedWords = [...hw].filter((w) => bw.has(w)).length;
  const ratio = hw.size ? sharedWords / Math.min(hw.size, bw.size || 1) : 0;
  if (!sharedTopics && ratio < 0.5) return 0;
  return sharedTopics * 2 + sharedWords + (h.page ? 1 : 0) + ratio;
}

/**
 * Matches the human's bugs to the tool's, best match first. One tool bug can hold several pages
 * (the same CSP problem on two pages is one bug); a human lists each page, so a bug matches one
 * human line for each of its pages, and a line with no page only once.
 */
export function compareWithHuman(list: HumanList, bugs: Bug[]): HumanCompare {
  const pairs: { h: number; b: number; s: number }[] = [];
  list.bugs.forEach((h, i) =>
    bugs.forEach((b, j) => {
      const s = similarity(h, b);
      if (s >= 2) pairs.push({ h: i, b: j, s });
    }),
  );
  pairs.sort((x, y) => y.s - x.s || x.h - y.h || x.b - y.b);
  const usedH = new Set<number>();
  // For each tool bug that matched: the pages its human lines named ("" for a line with no page).
  const usedB = new Map<number, Set<string>>();
  const both: HumanCompare["both"] = [];
  // Round 10: a tool bug whose best match is a "Not a bug:" line is a false alarm for certain.
  const falseAlarms: HumanCompare["falseAlarms"] = [];
  const alarmB = new Set<number>();
  for (const p of pairs) {
    if (alarmB.has(p.b)) continue;
    if (list.bugs[p.h].good) {
      if (usedB.has(p.b)) continue;
      alarmB.add(p.b);
      const b = bugs[p.b];
      falseAlarms.push({ human: list.bugs[p.h], bug: { id: b.id, title: b.title, severity: b.severity } });
      continue;
    }
    if (usedH.has(p.h)) continue;
    const page = list.bugs[p.h].page ? pathOf(list.bugs[p.h].page!) : "";
    const pages = usedB.get(p.b);
    if (pages && (!page || pages.has("") || pages.has(page) || bugs[p.b].pages.length < 2)) continue;
    usedH.add(p.h);
    usedB.set(p.b, new Set([...(pages ?? []), page]));
    const b = bugs[p.b];
    both.push({ human: list.bugs[p.h], bug: { id: b.id, title: b.title, severity: b.severity } });
  }
  both.sort((x, y) => list.bugs.indexOf(x.human) - list.bugs.indexOf(y.human));
  const real = list.bugs.filter((h) => !h.good);
  const onlyHuman = list.bugs.filter((h, i) => !h.good && !usedH.has(i));
  const onlyTool = bugs.filter((_, j) => !usedB.has(j) && !alarmB.has(j)).map((b) => ({ id: b.id, title: b.title, severity: b.severity }));
  return {
    tester: list.tester,
    at: list.at,
    ...(list.by ? { by: list.by } : {}),
    kind: list.kind ?? "human",
    both,
    onlyHuman,
    onlyTool,
    falseAlarms,
    counts: { human: real.length, good: list.bugs.length - real.length, tool: bugs.length, both: both.length, onlyHuman: onlyHuman.length, onlyTool: onlyTool.length, falseAlarms: falseAlarms.length },
  };
}
