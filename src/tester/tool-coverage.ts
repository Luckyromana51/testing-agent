import type { CaseResult, SiteMap } from "./types.js";

/*
 * Round 11 (Lucky B7, B10, B11, B12, B14): what a tool page promises and how much of it a test covered.
 * Pure functions, for tests: the browser parts are in the runner.
 */

export interface ToolLimits {
  /** "Up to 10 files". */
  files?: number;
  /** "50 MB" (per file or in total: the page's own words decide). */
  mb?: number;
  /** "200 pages". */
  pages?: number;
  /** The words the limits came from, for the report. */
  said: string[];
}

/** The limits a tool page states ("Up to 10 files · 50 MB", "Max file size: 25MB", "PDFs up to 200 pages"). */
export function limitsOf(text: string): ToolLimits {
  const t = text.replace(/\s+/g, " ");
  const out: ToolLimits = { said: [] };
  const files = /\b(?:up to|max(?:imum)?(?: of)?|at most|no more than|upto|limit(?: of)?:?)\s*(\d{1,3})\s*(?:files?|pdfs?|images?|pictures?|photos?|documents?)\b/i.exec(t) ?? /\b(\d{1,3})\s*(?:files?|pdfs?|images?|photos?) (?:max(?:imum)?|at (?:a|one) time|at once)\b/i.exec(t);
  if (files) {
    out.files = Number(files[1]);
    out.said.push(files[0].trim());
  }
  const mb = /\b(?:up to|max(?:imum)?(?: file)?(?: size)?:?|at most|no more than|upto|limit(?: of)?:?|files? (?:of )?up to|less than|under)\s*(\d{1,4}(?:\.\d+)?)\s*(mb|gb|megabytes?)\b/i.exec(t) ?? /\b(\d{1,4}(?:\.\d+)?)\s*(mb|gb)\s*(?:max(?:imum)?|limit|per file)\b/i.exec(t);
  if (mb) {
    out.mb = Number(mb[1]) * (/gb/i.test(mb[2]) ? 1000 : 1);
    out.said.push(mb[0].trim());
  }
  const pages = /\b(?:up to|max(?:imum)?(?: of)?|at most|no more than|upto|limit(?: of)?:?)\s*(\d{1,4})\s*pages?\b/i.exec(t);
  if (pages) {
    out.pages = Number(pages[1]);
    out.said.push(pages[0].trim());
  }
  return out;
}

export type ClaimKind = "in-browser" | "original-unchanged" | "deleted-after" | "no-signup" | "no-watermark" | "free" | "secure";

export interface Claim {
  kind: ClaimKind;
  /** The page's own words. */
  said: string;
  /** How the test checks it, or why a person has to. */
  how: string;
}

const CLAIMS: [ClaimKind, RegExp, string][] = [
  ["in-browser", /\b(works?|runs?|processed|happens?|converted?|done) (entirely |completely |right |locally )?(in|inside) your (web )?browser\b|\bnever (leaves?|leave) your (device|computer|browser)\b|\b(no|without) (file )?uploads?\b(?! limit)|\bfiles? (are|is) not uploaded\b|\b100% (private|local|client-side)\b|\bclient-side\b/i, "the network log is checked: none of the file's bytes may be sent to any server"],
  ["original-unchanged", /\boriginal (file|document|pdf|image)s? (stays?|remains?|is kept|are kept|unchanged|untouched)\b|\b(doesn't|does not|won't|will not) (change|modify|alter) (your|the) original\b/i, "the uploaded file is compared, byte for byte, before and after"],
  ["deleted-after", /\b(deleted|removed|erased|purged) (automatically |permanently )?(after|within) \d+ ?(minutes?|mins?|hours?|hrs?|days?)\b|\bautomatically (deleted|removed)\b/i, "cannot be seen from outside: a person checks with the site owner (or the server's clean-up job)"],
  ["no-signup", /\b(no|without) (sign[- ]?up|registration|account|login|sign[- ]?in)( (needed|required))?\b/i, "the tool's main task is run without signing in, and must not ask to"],
  ["no-watermark", /\b(no|without) watermarks?\b/i, "the result is checked for a watermark (pictures: the corners; PDFs: the text)"],
  ["free", /\b(100% )?free\b(?! (trial|plan|account))|\bno (hidden )?(cost|charge|fees?)\b/i, "the main task is run to the end: it must not stop at a payment or upgrade wall"],
  ["secure", /\b(ssl|https|256-bit|encrypted) (secure|encryption|connection|upload)\b|\bsecure(ly)? (upload|transfer|processing)\b/i, "the page and every upload go over HTTPS"],
];

/**
 * The sentence a promise sits in ("Free, no sign-up"), cut at whole words, never mid-word as in
 * "n the order you choose. free, no sign-up. drop images here or choose f".
 */
export function sentenceAt(t: string, at: number, end: number): string {
  const STOP = /[.!?|·•]/;
  let s = at;
  while (s > 0 && at - s < 80 && !STOP.test(t[s - 1])) s--;
  let e = end;
  while (e < t.length && e - end < 80 && !STOP.test(t[e])) e++;
  let out = t.slice(s, e);
  if (s > 0 && !STOP.test(t[s - 1])) out = out.replace(/^\S*\s+/, "");
  if (e < t.length && !STOP.test(t[e])) out = out.replace(/\s+\S*$/, "");
  return out.trim().replace(/^./, (c) => c.toUpperCase());
}

/** The promises a tool page makes, each with how it is tested. */
export function claimsOf(text: string): Claim[] {
  const t = text.replace(/\s+/g, " ");
  const out: Claim[] = [];
  for (const [kind, re, how] of CLAIMS) {
    const m = re.exec(t);
    if (m) out.push({ kind, said: sentenceAt(t, m.index, m.index + m[0].length), how });
  }
  return out;
}

/**
 * Round 11 (Lucky B12: "for a browser-only tool, check that the file's bytes are never sent"): a
 * request body carries the file when it holds a run of the file's own bytes (a 48-byte piece from
 * its start, middle and end, so a header alone does not count). Pure, for tests.
 */
export function carriesFile(body: Buffer, file: Buffer): boolean {
  if (file.length < 64 || body.length < 48) return false;
  const pieces = [Math.floor(file.length * 0.1), Math.floor(file.length / 2), Math.max(0, file.length - 80)].map((at) => file.subarray(at, at + 48));
  return pieces.some((p) => p.length === 48 && body.includes(p));
}

/** The pages with an upload tool on them. */
export function toolPages(site: SiteMap): string[] {
  return [...new Set(site.pages.filter((p) => p.components.some((c) => c.kind === "file-upload")).map((p) => p.url))];
}

/**
 * Round 11 (Lucky B7: "Journeys covered: X of Y tool pages"): a tool page is covered when its main
 * journey (upload, run, download, check the file) ran to a result: passed or failed, not "Could not test".
 */
export function journeysLine(site: SiteMap, cases: Pick<CaseResult, "kind" | "url" | "status">[]): string | undefined {
  const tools = toolPages(site);
  if (!tools.length) return undefined;
  const ran = new Set(cases.filter((c) => c.kind === "upload-convert" && (c.status === "passed" || c.status === "failed")).map((c) => c.url));
  const missed = tools.filter((u) => !ran.has(u));
  return `Journeys covered: ${tools.length - missed.length} of ${tools.length} tool page${tools.length === 1 ? "" : "s"} (upload, run, download and check the file)${missed.length ? `. Not covered: ${missed.slice(0, 6).join(", ")}${missed.length > 6 ? ` and ${missed.length - 6} more` : ""} (see each page's tasks for why)` : ""}.`;
}

/** Round 11 (B14): a conversion is slow over 30 s, and a freeze over 90 s. */
export const SLOW_TOOL_MS = 30_000;

/** Round 11 (B14): one line on the time and size of a conversion. Pure. */
export function timingLine(ms: number, inBytes: number, outBytes?: number): string {
  const s = (ms / 1000).toFixed(1);
  const size = (b: number) => (b >= 1_000_000 ? `${(b / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1000))} KB`);
  return `The tool took ${s} s for ${size(inBytes)}${outBytes !== undefined ? ` and gave back ${size(outBytes)}` : ""}${ms > SLOW_TOOL_MS ? " (slow: over 30 s)" : ""}.`;
}

/** Round 11 (B14): a conversion that takes over a minute is flagged as too slow (Low). */
export const TOO_SLOW_TOOL_MS = 60_000;
