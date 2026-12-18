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
    // An answer key file can hold notes: a line that starts with "#" is not a bug.
    if (/^#(\s|$|[^/])/.test(raw.trim())) continue;
    let line = raw.trim().replace(/^([-*•·>]|\d{1,3}[.)]|\[[ x]\])\s*/i, "").trim();
    const good = GOOD_RE.test(line);
    if (good) line = line.replace(GOOD_RE, "").trim();
    line = line.replace(/^(critical|high|medium|low|minor|major|blocker)\s*[:\-–|]\s*/i, "").trim();
    if (line.replace(/[^a-z0-9]/gi, "").length < 3) continue;
    const url = line.match(/https?:\/\/[^\s,;|)]+/i)?.[0];
    const path = url ? undefined : line.match(/(?:^|\s|\()(\/[a-z0-9][\w\-./#%?=&]*)/i)?.[1];
    const page = (url ?? path)?.replace(/[.,;:]+$/, "");
    // "Broken link on /about" loses its "on"; "/admin: readable without signing in" keeps its "in".
    const atEnd = page ? new RegExp(`${page.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[.,;:]*\\s*$`).test(line) : false;
    let words = page ? line.replace(page, " ") : line;
    if (atEnd) words = words.replace(/\s+(on|at|in)\s*[:\-–]?\s*$/i, "");
    words = words.replace(/^\s*[|,;:\-–]\s*/, "").replace(/\s*[|,;:\-–]\s*$/, "").replace(/\s+/g, " ").trim();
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
  // Practice-site run: a bare "loads" ("shown on half the loads") made a typo match a compression bug.
  ["slow", /\b(slow(ly)?|speed|load(ing)? (time|slowly)|loads slowly|slow to (load|open)|lcp|performance|seconds|takes long|lag)\b/i],
  ["overlap", /\b(overlap(s|ping)?|on top of|over the|drawn over|covers?|covered|behind|hidden under|under the)\b/i],
  ["cut", /\b(cut( off)?|cut-off|truncated|clipped|cropped|chopped)\b/i],
  ["form", /\b(forms?|fields?|inputs?|text ?box|labels?|name attribute|unnamed|select( list| box| element)?|drop-?downs?|combo ?box|list ?box)\b/i],
  ["spelling", /\b(typos?|spelling|misspel\w*|spelt|grammar)\b/i],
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
  ["search", /\b(search(es|ing)?|filter(s|ing|ed)?|sort(s|ing|ed)?|sort order)\b/i],
  // Round 9: file tools ("the merge tool leaves out a file" against "Merge PDF files: ... failed").
  ["file-tool", /\b(merge[sd]?|convert(s|ed|ing|er)?|conversion|upload(s|ed|ing)?|download(s|ed|ing)?|pdfs?|files?)\b/i],
];

const STOP = new Set("the a an and or of on in at to is are was were be been it its this that with for from by as not no does do did has have had page site when after before there their they them should can could would will just very only also some any".split(" "));

// "files" and "file", "boxes" and "box" are the same word; "pages" is not "pag".
const stem = (w: string) => w.replace(/(ing|ed)$/i, "").replace(/(s|x|z|ch|sh)es$/i, "$1").replace(/([^s])s$/i, "$1");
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

/** A bug's text without the web addresses and paths it quotes. */
const withoutAddresses = (s: string) => s.replace(/https?:\/\/\S+|(?<![\w.])\/[^\s,;)]*/g, " ");

function bugText(b: Bug): string {
  // The grouping key holds the rule (axe:image-alt, ui:text-cut-off...): its words help the match.
  return `${b.title} ${b.key.split("|")[0].replace(/[:_\-]/g, " ")} ${b.category} ${b.actual ?? ""}`;
}

/** The pages a bug was linked from ("Linked from https://site/broken."), for a broken link the tool reports on its target. */
function linkedFrom(b: Bug): string[] {
  const out: string[] = [];
  // "Linked from /a (to /x, /y) and /b (to /z): fix..." names several pages; "Linked from /a." one.
  for (const m of `${b.why ?? ""} ${(b.steps ?? []).join(" ")} ${b.actual ?? ""}`.matchAll(/Linked from (.+?)(?::\s|\.(?:\s|$)|$)/g)) {
    for (const part of m[1].replace(/\([^)]*\)/g, " ").split(/\s+and\s+/)) {
      const t = part.trim().replace(/[.,;:)]+$/, "");
      if (t) out.push(t === "the home page" ? "/" : pathOf(t.split(/\s/)[0]));
    }
  }
  return out;
}

/** The addresses a bug's text names: the broken links of a page, the page a tester task failed on. */
function addressesIn(b: Bug): string[] {
  return [...(b.actual ?? "").matchAll(/(?:^|[\s(;,])(\/[a-z0-9][\w\-./]*)/gi)].map((m) => pathOf(m[1].replace(/[.,;:]+$/, "")));
}

/** The bug page a line names in its words ("/contact-us/ is not found"), so one 404 bug can match a line per missing page. */
function namedPage(h: HumanBug, b: Bug): string | undefined {
  const words = h.text.toLowerCase();
  // The bug's pages, and the addresses its text names (the broken links of one page: /status_codes/404, /status_codes/500).
  const named = [...b.pages.map(pathOf), ...addressesIn(b)];
  return [...new Set(named)]
    .filter((p) => p !== "/")
    .sort((x, y) => y.length - x.length)
    .find((p) => new RegExp(`${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(words));
}

/**
 * The part of a bug's text a line is about, when the text lists several problems ("Add to cart does
 * nothing for A; Remove does nothing for B"): a human writes one line for each, so one bug can match
 * a line per part. Only a clear best part counts.
 */
function partOf(h: HumanBug, b: Bug): number | undefined {
  const parts = (b.actual ?? "").split(/;\s+/);
  if (parts.length < 2) return undefined;
  const hw = wordsOf(h.text);
  const scores = parts.map((p) => [...wordsOf(p)].filter((w) => hw.has(w)).length);
  const best = Math.max(...scores);
  if (best < 2 || scores.filter((x) => x === best).length > 1) return undefined;
  return scores.indexOf(best);
}

/*
 * Practice-site runs (the-internet, Sauce Demo, Juice Shop, W3C's BAD demo, 11 December 2026): a
 * shared broad topic was enough to pair a line with any bug on its page ("image without alt text"
 * with "No og:image", "no way to skip the navigation" with "no breadcrumbs"), which made the found
 * count look better than it was. A line that names a known kind of problem now matches only a bug
 * of that same kind; the looser topic match is kept for lines that name none of these.
 */
const CONCEPTS: { id: string; human: RegExp; tool: RegExp }[] = [
  { id: "alt-missing", human: /\b(images? (have|has) alt( text)?|without (any )?alt|no alt|missing alt|alt (text )?missing|without (a |any )?(real )?(text alternative|alternative text)|no (real )?(text alternative|alternative text)|has no alt)\b/i, tool: /\b(image alt|alternative text|img alt|role img alt|input image alt|area alt|without alt|no alt)\b/i },
  { id: "alt-quality", human: /\balt\b.*\b(too long|out of date|does not (match|explain)|instead of empty|file ?name|wrong)\b|\btext alternative\b.*\b(wrong|incorrect|inadequate)\b|\balt text does not\b/i, tool: /\balt text\b.*\b(too long|file ?name|placeholder|redundant|suspicious|says only)\b|\bimage redundant alt\b/i },
  { id: "link-name", human: /\blinks?\b.*\b(no (name|text)|without (a )?(name|text)|empty alt|has no name|holds only an image|icon|no alt(ernative text)?)\b|\b(blank|empty) link( text)?\b/i, tool: /\blink name\b|\blinks must have discernible/i },
  { id: "button-name", human: /\bbuttons?\b.*\b(no (name|text)|without (a )?name|no text)\b|\bempty buttons?\b/i, tool: /\bbutton name\b|\bbuttons must have discernible/i },
  { id: "lang", human: /\b(lang|page language|language of the page|no language)\b/i, tool: /\b(html has lang|html lang|lang attribute|valid lang|page language)\b/i },
  { id: "contrast", human: /\b(contrast|faint|light gr[ae]y)\b/i, tool: /\bcontrast\b/i },
  { id: "label", human: /\b(label(s|led)?|accessible name|caption)\b/i, tool: /\b(labels?|select name|accessible name|input field name)\b/i },
  { id: "bypass", human: /\b(skip|bypass|landmarks?|repeated navigation)\b/i, tool: /\b(bypass|skip link|skip to|landmarks?|region|main content area)\b/i },
  { id: "obsolete", human: /\b(presentational|font (and center )?tags?|obsolete|deprecated)\b/i, tool: /\b(obsolete|deprecated|presentational)\b/i },
  { id: "html-valid", human: /\b(html errors?|parse|parsing|obsolete|deprecated|presentational|font (and center )?tags?|invalid html)\b/i, tool: /\b(html error|obsolete|doctype|vnu|parse)\b/i },
  { id: "broken-link", human: /\b(broken link|dead link|not found|404|is broken|opens a 404)\b/i, tool: /\b(broken link|page error status|http 404|404|not found)\b/i },
  { id: "server-error", human: /\b(500|server error)\b/i, tool: /\b(500|server error|http 5\d\d)\b/i },
  { id: "broken-image", human: /\b(broken images?|images? (do not|don't|fail(s|ed)? to|does not) load|pictures? (do not|don't) load)\b/i, tool: /\b(pictures? do not load|images? do not load|broken images?|returned an error status)\b/i },
  { id: "js-error", human: /\b(javascript error|js error|console error|uncaught|exception|script error)\b/i, tool: /\b(uncaught|javascript error|console error|js errors?|page error)\b/i },
  { id: "heading-order", human: /\bheadings?\b.*\b(skips?|order|levels?|hierarch\w*)\b/i, tool: /\b(heading order|heading levels|skipping \d+ heading levels)\b/i },
  { id: "duplicate-id", human: /\bduplicate ids?\b|\bsame id\b/i, tool: /\bduplicate[ -]ids?\b/i },
  { id: "list-structure", human: /\b(li|dt|dd|list item)\b.*\b(parent|contained|outside)\b|\bimproperly nested lists?\b/i, tool: /\b(<li> elements|<dt> and <dd>|listitem|dlitem|list items?)\b|\bmust only directly contain\b/i },
  { id: "tabindex", human: /\btabindex\b/i, tool: /\btabindex\b/i },
  { id: "frame-title", human: /\b(i?frames?)\b.*\b(title|name)\b/i, tool: /\bframe[- ]title\b|\bframes must have\b/i },
  { id: "target-size", human: /\b(clickable|tap|touch|click) targets?\b|\binadequately.sized\b|\btargets? (are |is )?too small\b/i, tool: /\b(tap|touch|click) targets?\b|\btoo small to tap\b|\btarget size\b/i },
  { id: "media-alternative", human: /\b(audio|video|multimedia|sound)\b.*\b(text alternative|transcript|captions?|subtitles?)\b/i, tool: /\b(transcripts?|captions?|subtitles?|audio description)\b/i },
  { id: "h1", human: /\b(missing h1|no h1|h1 (is )?missing|without (an? )?h1|no (main|level.one) heading)\b/i, tool: /\b(page has heading one|page-has-heading-one|no <h1>|h1 missing|no h1|level-one heading|main heading)\b/i },
  { id: "heading-markup", human: /\bnot marked up as (a )?headings?\b|\bheadings? not marked up\b/i, tool: /\b(h1 missing|no <h1>|page has heading one|empty heading)\b/i },
  { id: "aria-role", human: /\baria role|\brole ["“]|misspelled aria/i, tool: /\baria roles?\b|for attribute "role"/i },
  { id: "page-title", human: /\b(same title|page title|titles? (does|do) not|title tag|<title>|document title)\b/i, tool: /\b(page title|document title|title element|same title|duplicate title|title tag|<title>)\b/i },
  { id: "justified", human: /\bjustif/i, tool: /\bjustif/i },
  { id: "colour-only", human: /\b(colou?r only|by colou?r|visually distinct|not distinct)\b/i, tool: /\b(colou?r only|link in text block|without relying on colou?r)\b/i },
  { id: "vague-link", human: /\b(read more|click here|link text|link purpose|does not say where)\b/i, tool: /\b(vague link|says only|link text|link purpose)\b/i },
  { id: "sort", human: /\bsort/i, tool: /\bsort/i },
  { id: "spelling", human: /\b(typos?|spelling|misspel\w*)\b/i, tool: /\b(typos?|spelling|misspel\w*)\b/i },
  { id: "same-picture", human: /\bsame (wrong )?(picture|image|photo)\b/i, tool: /\bsame (picture|image|photo)\b/i },
  { id: "add-to-cart", human: /\badd to cart\b/i, tool: /\badd(ed)? to (the )?cart\b/i },
  { id: "remove-from-cart", human: /\bremove\b.*\bcart\b/i, tool: /\bremove\b/i },
  { id: "wrong-product", human: /\b(different product|wrong product|item not found)\b/i, tool: /\b(different product|wrong product|item not found|another product|open the wrong page)\b/i },
  { id: "field-crosstalk", human: /\b(changes the \w+ name|changes another field|overwrit\w*)\b/i, tool: /\b(changed another field|changes another field|overwrit\w*|changed the \w+ field)\b|\btyping in "[^"]*" changed "/i },
  { id: "listing", human: /\b(folder|directory) listing|\blisted\b/i, tool: /\b(directory listing|list their files|folder listing|listing)\b/i },
  { id: "metrics", human: /\b(metrics|prometheus)\b/i, tool: /\b(metrics|prometheus)\b/i },
  { id: "api-docs", human: /\b(swagger|api documentation|api docs|openapi)\b/i, tool: /\b(swagger|api documentation|api docs|openapi)\b/i },
  { id: "csp", human: /\b(content-security-policy|content security policy|csp)\b/i, tool: /\b(content-security-policy|content security policy|csp)\b/i },
  { id: "cors", human: /\b(cors|access-control-allow-origin)\b/i, tool: /\b(cors|access-control-allow-origin)\b/i },
  { id: "robots", human: /\brobots\.?txt\b/i, tool: /\brobots\.?txt\b/i },
  { id: "confidential", human: /\b(confidential|secret|key files?|private key)\b/i, tool: /\b(confidential|secret|key files?|private (key|files?)|password safe)\b/i },
  { id: "no-sign-in", human: /\b(without (signing|logging) in|not signed in|without (a )?log ?in|unauthenticated)\b/i, tool: /\b(without (signing|logging) in|not signed in|without (a )?log ?in|unauthenticated|without cookies)\b/i },
  { id: "sqli", human: /\bsql injection|\bsqli\b/i, tool: /\bsql injection|\bsqli\b/i },
  { id: "xss", human: /\bxss\b|cross-site scripting/i, tool: /\bxss\b|cross-site scripting/i },
  { id: "slow", human: /\b(takes \d+ seconds|keeps loading|slow(ly)?)\b/i, tool: /\b(slow(ly)?|takes? \d+(\.\d+)? ?s(econds)?\b|keeps loading|hangs?|lcp)\b/i },
  { id: "reading-order", human: /\breading (order|sequence)|\blayout table/i, tool: /\blayout table|\breading order/i },
  { id: "list-markup", human: /\bnot marked up as a list\b/i, tool: /\b(list markup|marked up as a list)\b/i },
  { id: "table-headers", human: /\btable\b.*\b(headings?|headers?|th)\b/i, tool: /\b(th has data cells|td headers|table headers?|data table)\b/i },
  { id: "abbreviation", human: /\babbreviations?|acronyms?/i, tool: /\babbreviations? (are |is )?not explained|\babbr title/i },
  { id: "grouping", human: /\b(grouped|fieldset|legend)\b/i, tool: /\b(fieldset|radio group|grouped)\b/i },
  { id: "instructions", human: /\binstructions?\b/i, tool: /\binstructions?\b/i },
  { id: "keyboard", human: /\bkeyboard\b/i, tool: /\bkeyboard\b/i },
  { id: "change-on-input", human: /\b(changes page|jumps to another page|redirect on change|as soon as it changes)\b/i, tool: /\b(changes page|on change|onchange|on input)\b/i },
  { id: "emphasis", human: /\bemphasi[sz]ed\b/i, tool: /\bemphasi[sz]ed\b/i },
  { id: "font", human: /\bfont is hard to read\b/i, tool: /\b(font (is )?hard to read|text is too small|font size)\b/i },
  { id: "css-meaning", human: /\bcss\b.*\bmeaning\b/i, tool: /\bcss\b.*\bmeaning\b/i },
  { id: "spacing", human: /\btoo close\b/i, tool: /\b(columns?|line spacing|letter spacing|lines of text)\b.*\btoo close\b|\btoo close\b.*\b(columns?|lines of text)\b/i },
];

const conceptsOf = (s: string, side: "human" | "tool") => new Set(CONCEPTS.filter((c) => c[side].test(s)).map((c) => c.id));

/** How alike a human's line and a tool's bug are: 0 is not the same bug. */
export function similarity(h: HumanBug, b: Bug): number {
  if (h.page) {
    const want = pathOf(h.page);
    // Round 9: a human names the page with the broken link; the tool names the page it leads to.
    // Practice-site run: a tester task starts on the product list and fails on the checkout page it
    // reached, which its text names ("Typing in Last Name changed First Name on /checkout-step-one.html").
    if (!b.pages.some((p) => pathOf(p) === want) && !linkedFrom(b).includes(want) && !addressesIn(b).includes(want)) return 0;
  }
  const text = bugText(b);
  // GOV.UK audit run (12 December 2026): the words of the page addresses a bug lists ("Linked from
  // /tests/content-identified-by-location.html") paired a 404 with "Content identified by location".
  // Addresses decide the page above; only the bug's own words count here.
  const [hw, bw] = [wordsOf(h.text), wordsOf(withoutAddresses(text))];
  const sharedWords = [...hw].filter((w) => bw.has(w)).length;
  const ratio = hw.size ? sharedWords / Math.min(hw.size, bw.size || 1) : 0;
  const hc = conceptsOf(h.text, "human");
  if (hc.size) {
    const bc = conceptsOf(text, "tool");
    const shared = [...hc].filter((c) => bc.has(c)).length;
    if (!shared) return 0;
    return shared * 10 + sharedWords + (h.page ? 1 : 0) + ratio;
  }
  const [ht, bt] = [topicsOf(h.text), topicsOf(text)];
  // "link" and "error" alone are too common to make two bugs the same.
  const sharedTopics = [...ht].filter((t) => bt.has(t) && t !== "link" && t !== "error").length;
  // One broad topic and one shared word ("image") is not the same bug, and neither is one shared
  // word on its own ("Missing H1" and "No viewport meta tag ... missing").
  if (!(sharedTopics && sharedWords >= 2) && (ratio < 0.5 || sharedWords < 2)) return 0;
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
  // The bugs a line took without naming a page or a part.
  const plainUse = new Set<number>();
  const both: HumanCompare["both"] = [];
  // Round 10: a tool bug whose best match is a "Not a bug:" line is a false alarm for certain.
  const falseAlarms: HumanCompare["falseAlarms"] = [];
  // A bug on one page that a "Not a bug:" line covers is a false alarm. A bug on several pages is a
  // false alarm on the known-good page only (practice-site run: a 404 list that also held a page
  // asking for a password); its other pages can still match the key's real bugs.
  const alarmB = new Set<number>();
  const alarmAt = new Set<string>();
  for (const p of pairs) {
    if (alarmB.has(p.b)) continue;
    if (list.bugs[p.h].good) {
      const page = list.bugs[p.h].page ? pathOf(list.bugs[p.h].page!) : "";
      if (alarmAt.has(`${p.b}|${page}`) || usedB.get(p.b)?.has(page) || (usedB.has(p.b) && (!page || bugs[p.b].pages.length < 2))) continue;
      alarmAt.add(`${p.b}|${page}`);
      if (!page || bugs[p.b].pages.length < 2) alarmB.add(p.b);
      const b = bugs[p.b];
      falseAlarms.push({ human: list.bugs[p.h], bug: { id: b.id, title: b.title, severity: b.severity } });
      continue;
    }
    if (usedH.has(p.h)) continue;
    const named = namedPage(list.bugs[p.h], bugs[p.b]);
    const part = partOf(list.bugs[p.h], bugs[p.b]);
    const base = named ?? (list.bugs[p.h].page ? pathOf(list.bugs[p.h].page!) : "");
    const page = part === undefined ? base : `${base}#${part}`;
    const pages = usedB.get(p.b);
    if (pages) {
      // A line with no page, a bug already matched by one, or this page (or this part of it) taken.
      if (!base || pages.has("") || pages.has(page) || pages.has(base)) continue;
      // A whole-page line after a part of that page was taken.
      if (part === undefined && [...pages].some((k) => k.startsWith(`${base}#`))) continue;
      // A one-page bug takes one line that names neither a page nor a part. A line that names another
      // page ("/inventory-item.html: the last product opens ITEM NOT FOUND") is a different place.
      if (!named && part === undefined && bugs[p.b].pages.length < 2 && plainUse.has(p.b)) continue;
    }
    usedH.add(p.h);
    usedB.set(p.b, new Set([...(pages ?? []), page]));
    if (!named && part === undefined) plainUse.add(p.b);
    const b = bugs[p.b];
    both.push({ human: list.bugs[p.h], bug: { id: b.id, title: b.title, severity: b.severity } });
  }
  both.sort((x, y) => list.bugs.indexOf(x.human) - list.bugs.indexOf(y.human));
  const real = list.bugs.filter((h) => !h.good);
  const onlyHuman = list.bugs.filter((h, i) => !h.good && !usedH.has(i));
  const alarmed = new Set([...alarmAt].map((k) => Number(k.split("|")[0])));
  const onlyTool = bugs.filter((_, j) => !usedB.has(j) && !alarmed.has(j)).map((b) => ({ id: b.id, title: b.title, severity: b.severity }));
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
