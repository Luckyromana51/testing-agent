import { appendFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueKey } from "../group.js";
import { scanSite } from "../runner/scan.js";
import type { Finding, ScanResult } from "../types.js";
import { startKnownBugSite } from "./site.js";

/*
 * The known-bug benchmark (Lucky, December 2026). The tool tests our own known-bug site, and the
 * scorecard says which planted bugs it found, which it missed, and which false alarms it raised on
 * the trap pages. It runs in the test suite (so on every push, in GitHub's checks) and from the
 * command line (npm run benchmark, or inside Docker: node dist/benchmark/cli.js), which keeps a
 * history so a change that loses a bug or adds a false alarm shows up straight away.
 */

export interface Planted {
  /** The page the bug is planted on. */
  page: string;
  name: string;
  /** Matches the bug's grouping key or the rule of one of its findings. */
  expect: RegExp;
  /** Found on any page (a broken link is reported on the page that links to it, or on the target). */
  anyPage?: boolean;
}

export interface Trap {
  page: string;
  name: string;
  /** A finding on this page that matches is a false alarm. */
  forbid: RegExp;
}

export const PLANTED: Planted[] = [
  { page: "/terms", name: "\"I agree\" tick box covered by a bar on a phone", expect: /^(family:consent-agree|ui:consent-button-covered)$/ },
  { page: "/overlap", name: "Heading drawn over a paragraph", expect: /^(family:text-overlap|ui:text-overlap(-phone|-tablet)?)$/ },
  { page: "/labels", name: "Button label cut off with no \"…\"", expect: /^ui:text-cut-off$/ },
  { page: "/images", name: "Image with no alt text", expect: /^(axe:image-alt|missing-alt)$/ },
  { page: "/images", name: "Text with too little contrast", expect: /^(family:contrast|axe:color-contrast|low-contrast)$/ },
  { page: "/broken", name: "Link to a page that does not exist", expect: /^(broken-link|page-error-status)$/, anyPage: true },
  { page: "/script-error", name: "JavaScript error on load", expect: /^(js-exception|js-error|console-error|page-error)/ },
  { page: "/form", name: "Form fields with no name", expect: /^forms:unnamed-fields$/ },
  { page: "/spam", name: "Hidden spam links to other sites", expect: /^hack:hidden-links$/ },
  { page: "/slow", name: "Main picture appears after 3.5 s (LCP)", expect: /^(family:slow-load|perf:lcp)$/ },
  { page: "/offer", name: "Countdown that starts again on every visit", expect: /^dark:fake-timer$/ },
];

export const TRAPS: Trap[] = [
  { page: "/blog/security-story", name: "Article that quotes \"hacked by\" is not a defaced page", forbid: /^hack:defaced/ },
  { page: "/menu", name: "Dropdown menu links are not hidden spam links", forbid: /^hack:hidden-links$/ },
  { page: "/real-sale", name: "Countdown to a real date is not a fake timer", forbid: /^dark:fake-timer$/ },
  { page: "/ellipsis", name: "Text cut with \"…\" on purpose is not a cut-off label", forbid: /^ui:text-cut-off$/ },
  { page: "/strict-csp", name: "The tool's own checks cause no CSP violations", forbid: /csp-violation/ },
  { page: "/sticky-bar", name: "Page text scrolling under a fixed bar is not overlapping text", forbid: /^ui:text-overlap/ },
  { page: "/honeypot", name: "A honeypot and a disabled field are not unnamed fields", forbid: /^forms:unnamed-fields$/ },
  { page: "/contact-chat", name: "An \"I agree\" box behind a chat panel that opens on purpose is not covered", forbid: /^ui:consent-(button-covered|no-button)$/ },
  { page: "/insights/hiring-guide", name: "Article text that mentions accepting a policy is not a consent screen", forbid: /^ui:consent-/ },
  { page: "/outside", name: "A link that sends the browser to another site (a sign-in page) is not tested", forbid: /./ },
];

/** The checks the benchmark runs: the ones its planted bugs and traps are about. */
export const BENCHMARK_AGENTS = [
  "web.seo",
  "web.accessibility",
  "web.links",
  "web.js-errors",
  "web.forms",
  "sec.hacked",
  "ui.consent-gate",
  "ui.overlap",
  "ui.overlap-phone",
  "ui.cut-text",
  "ux.dark-patterns",
  "ux.fake-timer",
  "web.speed",
  "a11y.text-spacing",
];

export interface Scorecard {
  at: string;
  version?: string;
  planted: number;
  found: string[];
  missed: string[];
  traps: number;
  falseAlarms: { trap: string; finding: string }[];
  ms: number;
}

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/** Which planted bugs a test found, which it missed, and what it reported on the trap pages. Pure, for tests. */
export function scoreBenchmark(findings: Finding[]): Omit<Scorecard, "at" | "ms" | "version"> {
  const live = findings.filter((f) => f.severity !== "info");
  const hit = (p: Planted) => live.some((f) => (p.anyPage || pathOf(f.pageUrl) === p.page) && (p.expect.test(f.rule) || p.expect.test(issueKey(f))));
  const found = PLANTED.filter(hit).map((p) => `${p.page}: ${p.name}`);
  const missed = PLANTED.filter((p) => !hit(p)).map((p) => `${p.page}: ${p.name}`);
  const falseAlarms = TRAPS.flatMap((t) => live.filter((f) => pathOf(f.pageUrl) === t.page && t.forbid.test(f.rule)).map((f) => ({ trap: `${t.page}: ${t.name}`, finding: f.title })));
  return { planted: PLANTED.length, found, missed, traps: TRAPS.length, falseAlarms };
}

/** Runs the tool against the known-bug site and returns the scorecard (and the full result). */
export async function runBenchmark(opts: { log?: (m: string) => void; version?: string } = {}): Promise<{ card: Scorecard; result: ScanResult }> {
  const site = await startKnownBugSite();
  const dir = await mkdtemp(path.join(tmpdir(), "glv-benchmark-"));
  const before = { allow: process.env.ALLOW_PRIVATE_TARGETS, tools: process.env.DEFAULT_TOOLS };
  // Our own site on this machine: allowed for this test only, and no outside tools.
  process.env.ALLOW_PRIVATE_TARGETS = "1";
  process.env.DEFAULT_TOOLS = "none";
  const started = Date.now();
  try {
    const result = await scanSite({ url: site.url, maxPages: 30, agents: BENCHMARK_AGENTS, artifactsDir: dir, parallel: 4, onProgress: opts.log });
    const card: Scorecard = { at: new Date().toISOString(), ...(opts.version ? { version: opts.version } : {}), ...scoreBenchmark(result.findings), ms: Date.now() - started };
    return { card, result };
  } finally {
    if (before.allow === undefined) delete process.env.ALLOW_PRIVATE_TARGETS;
    else process.env.ALLOW_PRIVATE_TARGETS = before.allow;
    if (before.tools === undefined) delete process.env.DEFAULT_TOOLS;
    else process.env.DEFAULT_TOOLS = before.tools;
    await site.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** The benchmark's history file, one scorecard per line. */
export const historyFile = (dataDir: string) => path.join(dataDir, "benchmark-history.jsonl");

export async function readHistory(dataDir: string): Promise<Scorecard[]> {
  try {
    return (await readFile(historyFile(dataDir), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Scorecard);
  } catch {
    return [];
  }
}

export async function saveScorecard(dataDir: string, card: Scorecard): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await appendFile(historyFile(dataDir), JSON.stringify(card) + "\n");
}

/** What changed since the last run: bugs it stopped finding, and new false alarms. */
export function changes(card: Scorecard, previous?: Scorecard): { lost: string[]; gained: string[]; newFalse: string[]; goneFalse: string[] } {
  if (!previous) return { lost: [], gained: [], newFalse: [], goneFalse: [] };
  const fa = (c: Scorecard) => new Set(c.falseAlarms.map((x) => `${x.trap} -> ${x.finding}`));
  const [now, then] = [fa(card), fa(previous)];
  return {
    lost: card.missed.filter((m) => previous.found.includes(m)),
    gained: card.found.filter((m) => previous.missed.includes(m)),
    newFalse: [...now].filter((x) => !then.has(x)),
    goneFalse: [...then].filter((x) => !now.has(x)),
  };
}

/** The scorecard in plain lines, for the command line. */
export function describeCard(card: Scorecard, history: Scorecard[] = []): string {
  const prev = history.at(-1);
  const ch = changes(card, prev);
  const lines = [
    `Known-bug benchmark, ${new Date(card.at).toLocaleString("en-IN")}${card.version ? ` (version ${card.version})` : ""}, ${Math.round(card.ms / 1000)} s`,
    `Found ${card.found.length} of ${card.planted} planted bugs · ${card.falseAlarms.length} false alarm${card.falseAlarms.length === 1 ? "" : "s"} on ${card.traps} trap pages`,
    ...card.missed.map((m) => `  MISSED   ${m}`),
    ...card.falseAlarms.map((x) => `  FALSE    ${x.trap}: reported "${x.finding}"`),
  ];
  if (prev) {
    lines.push(`Since the last run (${new Date(prev.at).toLocaleString("en-IN")}): ${ch.lost.length} bug(s) no longer found, ${ch.gained.length} newly found, ${ch.newFalse.length} new false alarm(s), ${ch.goneFalse.length} false alarm(s) gone.`);
    for (const l of ch.lost) lines.push(`  LOST     ${l}`);
    for (const l of ch.newFalse) lines.push(`  NEW FALSE ALARM ${l}`);
  }
  const recent = [...history.slice(-4), card];
  if (recent.length > 1) lines.push(`Last ${recent.length} runs: ${recent.map((c) => `${c.found.length}/${c.planted} found, ${c.falseAlarms.length} false`).join(" · ")}`);
  return lines.join("\n");
}
