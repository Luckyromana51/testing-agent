import { resultScopeKey } from "./scope.js";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { bugList, CATEGORY_NAME, compareRuns, effectiveScore, falseAlarms, partialAreas, plainText, withoutCount, type Bug } from "./bugs.js";
import { handbookReport } from "./handbook.js";
import { describeTool, TOOLS } from "./tools/index.js";
import { checkOutcomes, notConnectedWhy, OUTCOME_LABEL, ranLine, type Outcome } from "./outcomes.js";
import { MANUAL_LABEL } from "./manual-checks.js";
import { plainSummary, topFixes } from "./priority.js";
import { groupFindings } from "./group.js";
import { rulesOfGroup, type SiteSnapshot } from "./history.js";
import { DECISION_WORD, releaseSummary, type ReleaseSummary } from "./release.js";
import type { Category, Issue, Run, TestPlan } from "./types.js";
import { wcagReport } from "./wcag.js";

/**
 * The client report, short: page 1 is the score and how it is worked out, the bugs by severity,
 * the five fixes to do first and what could not be tested; page 2 is every Critical and High bug
 * in one simple format; page 3 is a small table of the Medium and Low bugs with the quick wins
 * marked. The long tables (testing types, WCAG, cookies, journeys, pictures) are in the appendix.
 * The PDF is the same page printed by our own Chromium, so nothing leaves the server.
 */
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Round 7 (Lucky): no "…" cut-offs. A long text keeps its whole sentences up to the length (the
 * first sentence always, whole), never half a sentence.
 */
/**
 * Shortens to whole sentences. Round 8 (Lucky: "Fix: org").", "Measured: 19)"): a sentence ends at
 * . ! or ? followed by a space, never at the dot inside "letsencrypt.org" or "3.5 s". When the first
 * sentence alone is too long, it is cut at a word with "…".
 */
export const cut = (s: string, n: number) => {
  if (s.length <= n) return s;
  let out = "";
  for (const x of s.split(/(?<=[.!?])\s+/)) {
    const next = out ? `${out} ${x}` : x;
    if (next.length > n) break;
    out = next;
  }
  // Round 9 (Lucky: "'…' cut-offs in the CSP, DNS and privacy fixes"): never a sentence cut in the
  // middle. At least the whole first sentence is shown.
  return out ? out.trim() : (s.split(/(?<=[.!?])\s+/)[0] ?? s).trim();
};
/** The overview table has no room for a long hash: the bug card has it in full. */
const noHash = (s: string) => s.replace(/'?(sha(256|384|512)|nonce)-[A-Za-z0-9+/=]{16,}'?/g, "the hash shown in the bug card");
const firstOf = (s: string) => {
  const m = /^(.{20,260}?[.!?])(\s|$)/.exec(s);
  return m ? m[1] : s;
};
const LABEL: Record<Category, string> = CATEGORY_NAME;
const tone = (s: number) => (s >= 90 ? "#16a34a" : s >= 70 ? "#ca8a04" : "#dc2626");
const SEV_WORD = { critical: "Critical", high: "High", medium: "Medium", low: "Low" } as const;
const CHANGE_WORD = { new: "New", "came-back": "Came back", still: "Still open" } as const;

export interface ReportOptions {
  /** Earlier finished tests of the same site (runs or kept snapshots), newest first: New / Still open / Came back / Fixed. */
  earlier?: (Run | SiteSnapshot)[];
  /** The project's issues: false alarms are left out, and New / Came back / Fixed are shown. */
  issues?: Issue[];
  /** Where the test's pictures are, to put each bug's screenshot in the report. */
  artifactsDir?: string;
  /** Round 9: the project's test plan, for the release summary's risks. */
  plan?: TestPlan;
}

const CONFIDENCE_WORD = { high: "High", medium: "Medium", low: "Low" } as const;

/** Round 12 (Lucky 2): "12 pages (3 variants)": views of one page with other parameters are counted apart. */
export function pagesLine(pages: { url: string; variantOf?: string }[], isWeb = true): string {
  const variants = pages.filter((p) => p.variantOf).length;
  const n = pages.length - variants;
  return `${n} ${isWeb ? (n === 1 ? "page" : "pages") : n === 1 ? "item" : "items"}${variants ? ` (${variants} variant${variants === 1 ? "" : "s"})` : ""}`;
}

/** Round 9 (Lucky: "a release summary with coverage, not tested and why, risks, and a Go / No-go recommendation"). */
export function releaseSection(s: ReleaseSummary): string {
  const COV = { tested: "✓ Tested", partly: "Partly", "not-tested": "Not tested" } as const;
  const cov = s.coverage.map((c) => `<tr><td>${esc(c.area)}</td><td class="st ${c.status === "tested" ? "passes" : c.status === "partly" ? "partial" : "not-tested"}">${COV[c.status]}</td><td>${esc(cut(c.detail, 140))}</td></tr>`).join("");
  const nt = s.notTested.map((n) => `<li><b>${esc(n.what)}</b>: ${esc(cut(n.why, 200))}</li>`).join("");
  // Round 12 (Lucky 18: about 10 pages): the 6 biggest risks; the rest are bugs in the lists below.
  const risks = s.risks.slice(0, 6).map((x) => `<tr><td>${esc(x.risk)}</td><td><span class="sev ${x.level}">${SEV_WORD[x.level]}</span></td><td>${esc(cut(x.status, 160))}</td><td>${x.confidence ? CONFIDENCE_WORD[x.confidence] : ""}</td></tr>`).join("");
  const RESULT = { passed: "✓ Passed", failed: "✗ Failed", blocked: "Could not test", skipped: "Skipped", "not run": "Not run" } as const;
  const trace = (s.trace ?? []).map((t) => `<tr><td>${esc(cut(t.requirement, 160))}</td><td>${esc(cut(t.test, 160))}</td><td class="st ${t.result === "passed" ? "passes" : t.result === "failed" ? "fails" : "not-tested"}">${RESULT[t.result]}</td></tr>`).join("");
  const SIGN = { done: "☑", open: "☐", owner: "☐" } as const;
  const sign = (s.signOff ?? []).map((x) => `<li>${SIGN[x.state]} ${esc(x.item)}${x.state === "open" ? " <b>(open)</b>" : x.state === "owner" ? " Name: ____________ Date: ________" : ""}</li>`).join("");
  return `<section class="release ${s.decision}"><h2>Release summary: <span class="decision">${DECISION_WORD[s.decision]}</span></h2><p><b>${esc(s.headline)}</b> This is a recommendation; the owner decides.</p>${s.scope ? `<p class="muted"><b>Scope:</b> ${esc(s.scope)}</p>` : ""}<ul>${s.reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
<details open><summary><b>Coverage</b></summary><table><tr><th>Area</th><th>Result</th><th>Detail</th></tr>${cov}</table></details>
${nt ? `<details><summary><b>Not tested and why (${s.notTested.length})</b></summary><ul>${nt}</ul></details>` : ""}
${risks ? `<details open><summary><b>Risks</b></summary><table><tr><th>Risk</th><th>Level</th><th>Status</th><th>Confidence</th></tr>${risks}</table>${s.risks.length > 6 ? `<p class="muted">And ${s.risks.length - 6} more: they are the bugs below.</p>` : ""}</details>` : ""}
${trace ? `<details open><summary><b>Requirements, tests and results (${s.trace!.length})</b></summary><table><tr><th>Requirement</th><th>Test</th><th>Result</th></tr>${trace}</table></details>` : ""}
${sign ? `<details open><summary><b>Acceptance sign-off</b></summary><ul class="signoff">${sign}</ul></details>` : ""}
${s.outside?.length ? `<details><summary><b>Outside this release (${s.outside.length})</b>: other people's domains and services, not a reason to stop the release</summary><table><tr><th>Risk</th><th>Level</th><th>Status</th></tr>${s.outside.map((x) => `<tr><td>${esc(x.risk)}</td><td><span class="sev ${x.level}">${SEV_WORD[x.level]}</span></td><td>${esc(cut(x.status, 200))}</td></tr>`).join("")}</table></details>` : ""}</section>`;
}

/** A picture as a data: address (the report fetches nothing), when it is small enough. */
function inline(dir: string | undefined, file: string | undefined): string | null {
  if (!dir || !file || !/^[\w.-]+\.(jpe?g|png)$/i.test(file)) return null;
  const full = path.join(dir, file);
  try {
    if (!existsSync(full) || statSync(full).size > 700_000) return null;
    return `data:image/${/png$/i.test(file) ? "png" : "jpeg"};base64,${readFileSync(full).toString("base64")}`;
  } catch {
    return null;
  }
}

const STYLE = `
@page{size:A4;margin:16mm 14mm}
body{font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#16202e;font-size:12.5px;line-height:1.5;margin:0;padding:24px;max-width:900px;margin:auto}
header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid #2563eb;padding-bottom:12px;margin-bottom:18px}
h1{font-size:24px;margin:4px 0}h2{font-size:17px;margin:22px 0 8px;border-bottom:1px solid #e3e7ed;padding-bottom:4px;page-break-after:avoid}
.brand{font-weight:800;color:#2563eb;font-size:15px}.muted{color:#5f6b7a;font-size:11.5px}
.overall{display:flex;gap:18px;align-items:center}.big{font-size:46px;font-weight:800}
.scores{display:flex;flex-wrap:wrap;gap:10px;margin:12px 0}.score{border:1px solid #e3e7ed;border-radius:8px;padding:8px 12px;min-width:90px}.score b{font-size:22px;display:block}
.sevs{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:10px 0}.sevbox{border-radius:8px;padding:8px 10px;color:#fff}.sevbox b{font-size:24px;display:block}
.sevbox.critical{background:#b91c1c}.sevbox.high{background:#ea580c}.sevbox.medium{background:#ca8a04}.sevbox.low{background:#2563eb}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #e3e7ed;padding:5px 6px;text-align:left;vertical-align:top}th{font-size:11px;color:#5f6b7a;text-transform:uppercase}
.sev{display:inline-block;white-space:nowrap;flex-shrink:0;font-size:10px;font-weight:700;text-transform:uppercase;padding:1px 6px;border-radius:4px;color:#fff;background:#64748b}
.sev.critical{background:#b91c1c}.sev.high{background:#ea580c}.sev.medium{background:#ca8a04}.sev.low{background:#2563eb}
.tag{display:inline-block;font-size:10px;font-weight:700;padding:1px 6px;border-radius:4px;border:1px solid #16a34a;color:#15803d;margin-left:4px}.tag.new{border-color:#2563eb;color:#1d4ed8}.tag.back{border-color:#dc2626;color:#b91c1c}
.bug{border:1px solid #e3e7ed;border-left:4px solid #ea580c;border-radius:6px;padding:10px 12px;margin:10px 0;page-break-inside:avoid}.bug.critical{border-left-color:#b91c1c}
.bug p{margin:5px 0}.bug ol{margin:4px 0 4px 18px;padding:0}.fix{background:#effaf3;padding:6px 8px;border-radius:4px}
.manual{border:1px dashed #94a3b8;border-left:4px solid #64748b;border-radius:6px;padding:8px 12px;margin:8px 0;page-break-inside:avoid}.manual p{margin:4px 0}.manual ol,.manual ul{margin:4px 0 4px 18px;padding:0}.mkind{display:inline-block;font-size:10.5px;font-weight:600;background:#e2e8f0;color:#334155;border-radius:4px;padding:1px 6px;margin-right:4px}
.ea{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:6px 0}.ea.three{grid-template-columns:1fr 1fr 1fr}.ea div{background:#f6f8fa;border-radius:4px;padding:6px 8px}.ea .act{background:#fef2f2}.ea .meas{background:#eff6ff}
.mini-ea{font-size:11.5px;margin:3px 0}.mini-ea span{display:block}.parts{margin:6px 0;font-size:11.5px}.parts th{font-size:10px}
.tag.still{border-color:#64748b;color:#475569}.tag.env{border-color:#7c3aed;color:#6d28d9}
.capline{background:#fff7ed;border:1px solid #fdba74;border-radius:6px;padding:6px 10px}
.release{border:2px solid #cbd5e1;border-radius:8px;padding:4px 14px 10px;margin:12px 0}.release.go{border-color:#16a34a}.release.go-with-risks{border-color:#d97706}.release.no-go{border-color:#dc2626}.release .decision{padding:2px 10px;border-radius:6px;color:#fff;background:#64748b}.release.go .decision{background:#16a34a}.release.go-with-risks .decision{background:#d97706}.release.no-go .decision{background:#dc2626}.release details{margin:6px 0}.release summary{cursor:pointer}
.signin-failed{background:#fef2f2;border:2px solid #dc2626;color:#7f1d1d;border-radius:6px;padding:8px 12px;margin:8px 0}
.shot{max-width:100%;max-height:150px;border:1px solid #e3e7ed;border-radius:4px;margin-top:6px}.shot.phone{max-height:300px;max-width:150px}
.partlist{margin:4px 0 4px 16px;padding:0;font-size:11.5px}.raw{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:10.5px;white-space:pre-wrap;word-break:break-all;background:#f6f8fa;border-radius:4px;padding:6px 8px;margin:4px 0}
.trend{display:flex;align-items:center;gap:8px;font-size:11.5px;color:#3c4654;margin:4px 0}.minor td{padding:4px 6px}.minor .one{font-size:11.5px;color:#3c4654}
.small-box{border:1px dashed #cbd2db;border-radius:8px;padding:8px 12px;font-size:11.5px;color:#3c4654}.ranline{margin:0 0 4px;font-size:12.5px;color:#1f2733}.small-box ul{margin:4px 0 0 16px;padding:0}
.st.fails{color:#dc2626;font-weight:700}.st.passes{color:#16a34a}.st.manual{color:#5f6b7a}.st.not-tested{color:#ca8a04}.st.partial{color:#d97706}
.bugid{white-space:nowrap}.bug,td{overflow-wrap:anywhere}.taskshot{margin:6px 0 10px;page-break-inside:avoid}.shots{display:grid;grid-template-columns:1fr 1fr;gap:10px}.shots .shot{max-height:140px}.tasklist{font-size:11px;line-height:1.45;color:#3c4654}.taskshot figcaption{font-size:12px;margin-top:4px}.page{page-break-before:always}tr{page-break-inside:avoid}footer{margin-top:30px;color:#5f6b7a;font-size:11px;border-top:1px solid #e3e7ed;padding-top:8px}
@media (max-width:640px){body{padding:16px}.sevs{grid-template-columns:repeat(2,1fr)}.ea,.ea.three{grid-template-columns:1fr}header{flex-direction:column;align-items:flex-start;gap:8px}}
`;

const pageLinks = (pages: string[], n = 4) => pages.slice(0, n).map((p) => `<a href="${esc(p)}">${esc(p)}</a>`).join(", ") + (pages.length > n ? ` and ${pages.length - n} more` : "");

const VIEW_WORD = { phone: "phone, 390 px wide", tablet: "tablet, 820 px wide", desktop: "desktop" } as const;
const ENV_NOTE = "Environment dependent: measured on the test server, which has no graphics card, so a visitor's phone or computer may do better. Shown for information, not counted in the score.";

/** Expected, actual and the measured value: the same three boxes on every bug. */
function eaBoxes(b: Bug): string {
  return `<div class="ea${b.measured ? " three" : ""}"><div><b>Expected</b><br>${esc(b.expected)}</div><div class="act"><b>Actual</b><br>${esc(b.actual)}</div>${b.measured ? `<div class="meas"><b>Measured</b><br>${esc(b.measured)}</div>` : ""}</div>`;
}

/** The parts of a joined bug, one line each. The bug's one "Should be" is in its Expected box; a part adds only its own short target. */
const partsTable = (b: Bug) =>
  b.parts?.length
    ? `<ul class="partlist">${b.parts
        .map((p) => `<li><b>${esc(p.name)}</b>: ${esc(cut(p.value.replace(/\.$/, ""), 140))}${p.expected && p.expected.length <= 40 && !b.expected.includes(p.expected) ? ` <span class="muted">(should be ${esc(p.expected)})</span>` : ""}${p.pages > 1 ? ` <span class="muted">· ${p.pages} pages</span>` : ""}</li>`)
        .join("")}</ul>`
    : "";

const tags = (b: Bug) =>
  `${b.change && b.change !== "still" ? `<span class="tag ${b.change === "new" ? "new" : "back"}">${b.change === "new" ? (b.newPage ? "New (page tested for the first time)" : "New (page tested before)") : CHANGE_WORD[b.change]}</span>` : b.change === "still" ? '<span class="tag still">Still open</span>' : ""}${b.quickWin ? '<span class="tag">Quick win</span>' : ""}${b.envDependent ? '<span class="tag env">Environment dependent</span>' : ""}${b.underLoad ? '<span class="tag env">Measured under load</span>' : ""}${b.openRuns ? `<span class="tag still">Open for ${b.openRuns} runs</span>` : ""}`;

function bugBlock(b: Bug, dir?: string, picture = true): string {
  const pic = picture ? inline(dir, b.screenshot) : null;
  const caption = b.screenshotKind === "bug" ? `Picture of the bug (${VIEW_WORD[b.view ?? "desktop"]}), the problem outlined in red` : `The page where it was found (${VIEW_WORD[b.view ?? "desktop"]})`;
  const showFound = b.found && !b.measured && !b.parts && !b.actual.includes(b.found.split("\n")[0]);
  return `<div class="bug ${b.severity}"><div><span class="sev ${b.severity}">${SEV_WORD[b.severity]}</span> <b>${esc(b.title)}</b>${tags(b)} <span class="muted bugid">${esc(b.id)}</span></div>
<p class="muted"><b>Where:</b> ${pageLinks(b.pages)}</p>
<p>${esc(b.why)}</p>
<b>Steps to see it</b><ol>${b.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
${eaBoxes(b)}
${partsTable(b)}
${showFound ? `<p class="muted"><b>Details:</b> ${esc(b.found).replace(/\n/g, "<br>")}</p>` : ""}
${b.template ? `<p class="muted"><b>One fix for all pages:</b> the same element is on ${b.pages.length} pages (it is part of the site template).</p>` : ""}
${b.envDependent ? `<p class="muted">${ENV_NOTE}</p>` : ""}
${pic ? `<img class="shot${b.view === "phone" ? " phone" : ""}" src="${pic}" alt="${esc(caption)}"><div class="muted">${esc(caption)}</div>` : ""}
<p class="fix"><b>How to fix:</b> ${esc(b.fix)}</p></div>`;
}

/** The "What was not tested" box: every number says what it counts. */
export function notTestedBox(r: NonNullable<Run["result"]>): string {
  const outcomes = checkOutcomes(r);
  const by = (o: Outcome) => outcomes.list.filter((x) => x.outcome === o);
  const notTested = by("could-not-test");
  const optional = by("not-connected");
  const notApplicable = by("not-applicable");
  const reasons = (list: typeof notTested) => {
    const group = new Map<string, string[]>();
    for (const o of list) {
      const why = o.why ?? "";
      const names = group.get(why) ?? [];
      if (!names.includes(o.name)) names.push(o.name);
      group.set(why, names);
    }
    return [...group.entries()]
      .slice(0, 8)
      .map(([why, names]) => `<li><b>${esc(names.slice(0, 3).join(", "))}${names.length > 3 ? ` and ${names.length - 3} more` : ""}</b>: ${esc(why)}</li>`)
      .join("");
  };
  const optionalKinds = new Map<string, string[]>();
  for (const o of optional) {
    const why = notConnectedWhy(o.why ?? "");
    optionalKinds.set(why, [...(optionalKinds.get(why) ?? []), o.name]);
  }
  return `<div class="small-box"><p class="ranline"><b>${esc(ranLine(outcomes.counts))}.</b> A check that does not fit this site says "Not applicable": it is not a bug and does not count in the score.</p><b>${outcomes.list.length} checks</b> were switched on for this test (a check is one of the tool's own tests or outside tools; each is counted once): <b>${outcomes.counts.passed} passed</b> (ran, found nothing) · <b>${outcomes.counts.failed} found bugs</b> (the bugs above) · <b>${notTested.length} could not test</b> (should have run but could not; reasons below) · <b>${optional.length} not connected</b> (optional: they need a connection or permission the project does not have, so they never make a score partial) · <b>${notApplicable.length} not applicable</b> (do not fit this site).
${notTested.length ? `<div><b>Could not test (${notTested.length})</b><ul>${reasons(notTested)}</ul></div>` : ""}
${optional.length ? `<div><b>Not connected, optional (${optional.length})</b><ul>${[...optionalKinds.entries()].map(([why, names]) => `<li><b>${esc(names.slice(0, 4).join(", "))}${names.length > 4 ? ` and ${names.length - 4} more` : ""}</b>: ${esc(why)}</li>`).join("")}</ul></div>` : ""}
${notApplicable.length ? `<div class="muted">Not applicable (${notApplicable.length}): ${esc(notApplicable.slice(0, 12).map((o) => o.name).join(", "))}${notApplicable.length > 12 ? ` and ${notApplicable.length - 12} more` : ""}.</div>` : ""}
</div>`;
}


/**
 * "Needs manual check" (Lucky, round 6): what the test could not confirm, separate from the confirmed
 * bugs and not in the score, with 2 or 3 steps for a person to check each one.
 */
export function manualSection(r: NonNullable<Run["result"]>, dir?: string, max = 30): string {
  const items = r.manual ?? [];
  if (!items.length) return "";
  const sev = (s: string) => (s in SEV_WORD ? SEV_WORD[s as keyof typeof SEV_WORD] : "Info");
  const cards = items
    .slice(0, max)
    .map((m) => {
      const pic = inline(dir, m.screenshot);
      return `<div class="manual"><div><span class="mkind">${esc(MANUAL_LABEL[m.kind])}</span><b>${esc(m.title)}</b> <span class="muted">(${sev(m.severity)} if a person confirms it)</span></div>
<p class="muted"><b>Where:</b> ${pageLinks([m.pageUrl])}</p>
<p>${esc(m.why)}</p>
${m.evidence?.length ? `<b>What the test saw</b><ul>${m.evidence.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}<b>To check it</b><ol>${m.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>${pic ? `<img class="shot" src="${pic}" alt="What the test saw">` : ""}</div>`;
    })
    .join("");
  return `<section><h2>Needs manual check (${items.length})</h2><p class="muted">The test could not confirm these by a second, different check, or could not do the step at all (a field it could not find, a page that gave no answer). They are <b>not bugs</b> and <b>not in the score</b>. A person can check each one in a minute with the steps below.</p>${cards}${items.length > max ? `<p class="muted">And ${items.length - max} more in the online report.</p>` : ""}</section>`;
}

/**
 * Round 12 (Lucky 18: "the report is about 10 pages"): the main report's "Needs manual check": the
 * 3 most serious as short cards (no picture), the next 10 as one line each, and the count of the
 * rest. Every card, with its picture, is in the appendix.
 */
export function manualBrief(r: NonNullable<Run["result"]>, cards = 3, lines = 10): string {
  const order = ["critical", "high", "medium", "low", "info"];
  const items = [...(r.manual ?? [])].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
  if (!items.length) return "";
  const sev = (s: string) => (s in SEV_WORD ? SEV_WORD[s as keyof typeof SEV_WORD] : "Info");
  const short = items
    .slice(0, cards)
    .map((m) => `<div class="manual"><div><span class="mkind">${esc(MANUAL_LABEL[m.kind])}</span><b>${esc(m.title)}</b> <span class="muted">(${sev(m.severity)} if a person confirms it)</span></div><p class="muted"><b>Where:</b> ${pageLinks([m.pageUrl])}</p><p>${esc(cut(m.why, 260))}</p><b>To check it</b><ol>${m.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol></div>`)
    .join("");
  const next = items.slice(cards, cards + lines).map((m) => `<li><b>${esc(m.title)}</b> <span class="muted">(${sev(m.severity)} if confirmed · ${esc(m.pageUrl.replace(/^https?:\/\//, ""))})</span></li>`).join("");
  const left = items.length - cards - lines;
  return `<section><h2>Needs manual check (${items.length})</h2><p class="muted">The test could not confirm these by a second, different check, or could not do the step at all. They are <b>not bugs</b> and <b>not in the score</b>. The most serious ones are below; every one, with its picture and steps, is in the appendix.</p>${short}${next ? `<ul class="partlist">${next}</ul>` : ""}${left > 0 ? `<p class="muted">And ${left} more in the appendix and the online report.</p>` : ""}</section>`;
}

/** The bugs a person marked as a false alarm, found in this test or the last one, with their reason. */
export function falseAlarmList(r: NonNullable<Run["result"]>, issues: Issue[], fromHistory: { key: string; title: string }[] = []): { title: string; reason: string; by?: string }[] {
  const marked = issues.filter((i) => i.status === "false_alarm");
  if (!marked.length) return [];
  const hidden = falseAlarms(issues);
  const out = new Map<string, { title: string; reason: string; by?: string }>();
  const reasonOf = (key: string, rules: string[]) => marked.find((i) => i.fingerprint === key || (rules.length && rules.every((x) => i.falseAlarm?.rules.includes(x))));
  for (const g of groupFindings(r.findings.filter((f) => f.severity !== "info"))) {
    const rules = rulesOfGroup(g);
    if (!hidden.hides({ key: g.key, rules })) continue;
    const i = reasonOf(g.key, rules);
    out.set(g.key, { title: plainText(g.first.title), reason: i?.falseAlarm?.reason ?? "", by: i?.falseAlarm?.by });
  }
  for (const b of fromHistory) {
    if (out.has(b.key)) continue;
    const i = marked.find((x) => x.fingerprint === b.key);
    out.set(b.key, { title: plainText(b.title), reason: i?.falseAlarm?.reason ?? "", by: i?.falseAlarm?.by });
  }
  return [...out.values()];
}

/** The score over the last tests of the site, oldest first, as a small line and numbers. */
export function scoreTrend(earlier: (Run | SiteSnapshot)[], now: number, scope?: string): string {
  // Round 12 (Lucky 3: "compare the trend only across runs with the same scope").
  // A site record from before round 12 has no scope: those tests always covered the whole site.
  const keyOf = (e: Run | SiteSnapshot) => ("bugs" in e ? (e.scope ?? (scope?.startsWith("site|") ? scope : undefined)) : resultScopeKey(e.result));
  const same = scope ? earlier.filter((e) => keyOf(e) === scope) : earlier;
  const past = same
    .map((e) => ("bugs" in e ? e.score : e.result?.overallScore))
    .filter((x): x is number => typeof x === "number")
    .slice(0, 7)
    .reverse();
  if (!past.length) return "";
  const all = [...past, now];
  const w = 120;
  const h = 26;
  const lo = Math.min(...all) - 2;
  const hi = Math.max(...all) + 2;
  const pts = all.map((v, i) => `${((i / (all.length - 1)) * (w - 6) + 3).toFixed(1)},${(h - 3 - ((v - lo) / (hi - lo || 1)) * (h - 6)).toFixed(1)}`).join(" ");
  const diff = now - past[past.length - 1];
  const other = earlier.length - same.length;
  return `<div class="trend"><svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Score trend"><polyline fill="none" stroke="#2563eb" stroke-width="2" points="${pts}"/></svg><span><b>Score trend</b> over the last ${all.length} tests with the same scope: ${all.join(" → ")} (${diff > 0 ? `up ${diff}` : diff < 0 ? `down ${-diff}` : "no change"} since the last one).${other ? ` ${other} earlier test${other === 1 ? "" : "s"} of this site with another scope ${other === 1 ? "is" : "are"} left out.` : ""}</span></div>`;
}

export function reportHtml(run: Run, projectName: string, brand = process.env.REPORT_BRAND || "GLV Infotech Solutions", opts: ReportOptions = {}): string {
  const r = run.result!;
  const issues = opts.issues ?? [];
  const earlier = opts.earlier ?? [];
  const bugs = bugList(run, issues, earlier);
  const cmp = compareRuns(run, earlier, falseAlarms(issues));
  const shown = effectiveScore(run, issues);
  const partial = partialAreas(r);
  const count = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const b of bugs) count[b.severity]++;
  // Round 11 (Lucky A15: "the main report is 154 pages"): about 10 pages. The top 15 bugs (20 before round 12; worst
  // first) are in the main report: the first Critical and High ones as full cards, the rest as one
  // row each; every other bug is counted by area and severity, with its card in the appendix.
  const TOP = 15;
  // Round 12 (Lucky 18: "the report is about 10 pages"): 5 full cards, then one row each.
  const CARDS = 5;
  const topBugs = bugs.slice(0, TOP);
  const rest = bugs.slice(TOP);
  const major = topBugs.filter((b) => b.severity === "critical" || b.severity === "high").slice(0, CARDS);
  const minor = topBugs.filter((b) => !major.includes(b));
  const hidden = falseAlarms(issues);
  const groups = groupFindings(r.findings.filter((f) => f.severity !== "info")).filter((g) => !hidden.hides({ key: g.key, rules: rulesOfGroup(g) }));
  const date = new Date(run.finishedAt ?? run.createdAt).toLocaleString("en-IN", { dateStyle: "long", timeStyle: "short" });
  const isWeb = r.pages.length > 0 && /^https?:/.test(r.pages[0].url);
  const outcomes = checkOutcomes(r);
  const notTested = outcomes.list.filter((o) => o.outcome === "could-not-test");
  const fixed = cmp ? cmp.fixed : [];
  // Round 10 (Lucky: "'Fixed' must be honest"): false alarms the tool stopped making are not fixes.
  const corrected = cmp ? cmp.corrected : [];
  const scoreCards = (Object.entries(shown.scores) as [Category, number][])
    .map(([c, s]) => `<div class="score"><b style="color:${tone(s)}">${s}</b><span>${LABEL[c]}${partial.has(c) ? " (partial)" : ""}</span></div>`)
    .join("");
  const capping = bugs.filter((b) => b.severity === "critical" && (b.confidence ?? "high") === "high");
  const capLine = shown.cap
    ? `<p class="capline"><b>Score ${shown.cap.score}, capped to ${shown.overall}</b> because of ${capping.length || shown.cap.by.length} verified Critical bug${(capping.length || shown.cap.by.length) === 1 ? "" : "s"} (${esc((capping.length ? capping.map((b) => `${b.id}: ${b.title}`) : shown.cap.by).slice(0, 3).join("; "))}). Fix ${(capping.length || shown.cap.by.length) === 1 ? "it" : "them"}, or mark ${(capping.length || shown.cap.by.length) === 1 ? "it" : "them"} as a false alarm, and the score goes back to ${shown.cap.score}.</p>`
    : "";
  // Round 12 again (demo /mobile/apps run on 24 Dec compared with that day's /software run): when the
  // last test of the site had another scope, the line says so.
  const lastScope = earlier[0] ? ("bugs" in earlier[0] ? earlier[0].scope : resultScopeKey(earlier[0].result)) : undefined;
  const otherScope = Boolean(lastScope && resultScopeKey(r) && lastScope !== resultScopeKey(r));
  const lastDate = earlier[0] ? new Date("at" in earlier[0] ? earlier[0].at : earlier[0].createdAt).toLocaleDateString("en-IN", { dateStyle: "medium" }) : "";
  const since = cmp
    ? ` · since the last test of this site${lastDate ? ` (${esc(lastDate)}${otherScope ? ", a test with another scope" : ""})` : ""}: <b>${cmp.counts.new} new</b>${cmp.counts.newPage ? ` (${cmp.counts.newPage} on page${cmp.counts.newPage === 1 ? "" : "s"} tested for the first time)` : ""}, <b>${cmp.counts.still} still open</b>, <b>${cmp.counts.cameBack} came back</b>, <b>${cmp.counts.fixed} fixed</b> (not found in 2 tests in a row)${cmp.counts.notFound ? `, <b>${cmp.counts.notFound} not found this time</b> (fixed if the next test agrees)` : ""}${cmp.counts.notRetested ? `, <b>${cmp.counts.notRetested} not re-tested</b> (this test did not open their pages)` : ""}${cmp.counts.falseAlarms ? `, <b>${cmp.counts.falseAlarms} removed</b> (marked as a false alarm)` : ""}${cmp.counts.corrected ? `, <b>${cmp.counts.corrected} removed (false alarm)</b>: the tool's check was corrected or now shows it as information, nothing was fixed on the site` : ""}${cmp.counts.unsure ? `, <b>${cmp.counts.unsure} could not be confirmed this time</b> (in "Needs manual check", not counted as fixed)` : ""} (matched by bug ID)`
    : " · first test of this site";
  const manualCount = r.manual?.length ?? 0;
  const marked = falseAlarmList(r, issues, cmp?.falseAlarm);
  const top = topFixes(groups, 5)
    .map((t) => {
      const b = bugs.find((x) => x.key === t.group.key);
      return `<li><b>${esc(b?.title ?? t.group.first.title)}</b> <span class="sev ${t.group.severity}">${t.group.severity}</span>${b?.quickWin ? ' <span class="muted">quick win</span>' : ""}<div class="muted">${esc(b?.why ?? t.why)} · ${t.group.pages.length} page${t.group.pages.length === 1 ? "" : "s"}</div></li>`;
    })
    .join("");
  // Medium and Low: one compact row each (what is wrong, what it should be, the first step of the fix).
  // Their full cards, with steps, are in the appendix.
  const minorRows = minor
    .map(
      (b) =>
        `<tr><td><span class="sev ${b.severity}">${SEV_WORD[b.severity]}</span></td><td><b>${esc(b.title)}</b>${tags(b)} <span class="muted bugid">${esc(b.id)}</span><div class="one"><b>Should be:</b> ${esc(cut(b.expected, 160))}${b.measured ? ` <b>Measured:</b> ${esc(cut(b.measured, 90))}` : ""}</div><div class="one"><b>Fix:</b> ${esc(noHash(firstOf(b.fix)))}</div></td><td>${b.pages.length}</td><td>${b.effort === "minutes" ? "under 30 min" : b.effort === "hours" ? "a few hours" : "days"}</td></tr>`,
    )
    .join("");
  const restCounts = (() => {
    const by = new Map<Category, Record<"critical" | "high" | "medium" | "low", number>>();
    for (const b of rest) {
      const c = by.get(b.category) ?? { critical: 0, high: 0, medium: 0, low: 0 };
      c[b.severity]++;
      by.set(b.category, c);
    }
    return [...by.entries()]
      .sort((a, b) => Object.values(b[1]).reduce((x, y) => x + y, 0) - Object.values(a[1]).reduce((x, y) => x + y, 0))
      .map(([cat, c]) => `<li><b>${esc(LABEL[cat] ?? cat)}</b>: ${(["critical", "high", "medium", "low"] as const).filter((k) => c[k]).map((k) => `${c[k]} ${SEV_WORD[k]}`).join(", ")}</li>`)
      .join("");
  })();
  const tester = (r.tools ?? []).find((t) => t.id === "ai-tester");
  const tasks = (tester?.tasks ?? []).filter((t) => t.status !== "skipped");
  const TASK_WORD = { passed: "✓ Passed", failed: "✗ Failed", blocked: "Could not test", skipped: "Skipped" } as const;
  // Round 8 (Lucky): the same words as the bug list: a task that needs a person says "Needs manual check".
  const taskWord = (t: { status: keyof typeof TASK_WORD; manual?: boolean; toolError?: boolean }) => (t.toolError ? "Could not test (tool error)" : t.status === "blocked" && t.manual ? "Needs manual check" : TASK_WORD[t.status]);
  // Round 11 (Lucky B6: "And 8 more tasks…"): every task, one short line each (name and result);
  // what each one checked, with its pictures, is in the appendix.
  // Round 12 (Lucky 18: about 10 pages): the tasks that failed or could not be done get a row each;
  // the ones that passed are named in one compact line. Each one's steps and pictures: the appendix.
  const taskRows = tasks
    .filter((t) => t.status !== "passed")
    .sort((a, b) => (a.status === "failed" ? 0 : 1) - (b.status === "failed" ? 0 : 1))
    .map((t) => `<tr><td>${esc(cut(t.title, 120))}</td><td class="st ${t.status === "failed" ? "fails" : "not-tested"}">${taskWord(t)}</td></tr>`)
    .join("");
  const passedTasks = tasks.filter((t) => t.status === "passed");
  const passedLine = passedTasks.length ? `<p class="tasklist"><b class="st passes">✓ Passed (${passedTasks.length}):</b> ${passedTasks.map((t) => esc(cut(t.title, 70))).join(" · ")}</p>` : "";
  const consoleNote = (r.notes ?? []).find((n) => n.startsWith("Console and CSP"));
  // Round 9 (Lucky: "Add a picture of each failed task to the main report").
  const failedShots = tasks
    .filter((t) => t.status === "failed")
    .slice(0, 4)
    .map((t) => ({ t, pic: inline(opts.artifactsDir, t.screenshot) }))
    .filter((x) => x.pic)
    .map(({ t, pic }) => `<figure class="taskshot"><img class="shot" src="${pic}" alt="${esc(t.title)}"><figcaption><b>✗ ${esc(t.title)}</b><br><span class="muted">${esc(cut(t.checked, 240))}</span></figcaption></figure>`)
    .join("");
  const trend = scoreTrend(earlier, shown.overall, resultScopeKey(r));
  const loaded = r.findings.filter((f) => f.underLoad && f.severity === "info").length;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(projectName)} test report</title>
<style>${STYLE}</style></head><body>
<header><div><div class="brand">${esc(brand)}</div><h1>${esc(projectName)}</h1><div class="muted">${esc(r.startUrl)} · tested ${esc(date)}</div>${r.scope || r.purpose ? `<div class="muted">${r.scope ? `Scope: <b>${esc(r.scope.label)}</b>` : ""}${r.scope && r.purpose ? " · " : ""}${r.purpose ? `Site purpose: <b>${esc(r.purpose.label)}</b>` : ""}</div>` : ""}</div>
<div class="overall"><div><div class="big" style="color:${tone(shown.overall)}">${shown.overall}</div><div class="muted">overall score out of 100${partial.size ? " (partial)" : ""}</div></div></div></header>
${r.signIn && !r.signIn.ok ? `<div class="signin-failed"><b>Sign-in failed: signed-in checks not run.</b> ${esc(cut(r.signIn.error ?? "", 300))} Only the public pages were tested; the signed-in pages, screens and checks are "Could not test", and the score is partial.</div>` : ""}
<div class="scores">${scoreCards}</div>
${trend}
${capLine}
${releaseSection(releaseSummary(r, bugs, opts.plan))}
<p class="muted"><b>How the score works:</b> each area starts at 100. Every distinct bug takes points off once, whatever the number of pages it is on: Critical 25, High 10, Medium 4, Low 1, from half for one page up to the full amount when it is on every page. The overall score is the average of the areas that could be tested. A bug on the start page or a main task page counts fully; one on a page deep in the site counts less. A verified Critical bug (re-tested, high confidence) caps the score at 69 when it is on an important page (the start page, a main task page or a page one click away) or on a quarter of the site. Results that depend on the test machine are shown but not counted.${partial.size ? ` "Partial" means some checks of that area should have run but could not (see "What was not tested"); optional connections never make a score partial.` : ""}</p>
<h2>Bugs found</h2>
<div class="sevs">${(["critical", "high", "medium", "low"] as const).map((s) => `<div class="sevbox ${s}"><b>${count[s]}</b>${SEV_WORD[s]}</div>`).join("")}</div>
<p>${pagesLine(r.pages, isWeb)} tested · ${esc(ranLine(outcomes.counts))} · <b>${bugs.length} bug${bugs.length === 1 ? "" : "s"}</b>, each counted once with the pages it is on${manualCount ? ` · <b>${manualCount} need${manualCount === 1 ? "s" : ""} a manual check</b> (not bugs, not in the score; see "Needs manual check")` : ""}${since}.</p>
<h2>In short</h2><p>${esc(run.ai?.summary ?? plainSummary(r, isWeb ? "page" : "item", notTested.length))}</p>
${top ? `<h2>Fix these 5 first</h2><ol class="top">${top}</ol>` : ""}
${marked.length ? `<p class="muted"><b>Removed (${marked.length}): marked as a false alarm by your team and left out:</b> ${marked.slice(0, 10).map((m) => `${esc(m.title)}${m.reason ? ` (${esc(cut(m.reason, 120))})` : ""}`).join("; ")}${marked.length > 10 ? ` and ${marked.length - 10} more` : ""}</p>` : ""}
${r.domainShared ? `<p class="muted"><b>Domain checks (${r.domainShared.count}) are in the ${esc(r.domainShared.host)} report</b> of ${esc(r.domainShared.at.slice(0, 10))}: ${esc(r.domainShared.titles.slice(0, 6).join("; "))}. They belong to ${esc(r.domainShared.domain)} (DNS, email records, lookalike domains, demo hosts), so they are shown once per domain and are not counted here.</p>` : ""}
${corrected.length ? `<p class="muted"><b>Removed (false alarm) (${corrected.length}): reported by an older version of the tool, whose check was corrected or now shows it as information. Nothing changed on the site, so they are not "Fixed":</b> ${corrected.slice(0, 10).map((c) => `${esc(withoutCount(plainText(c.title)))} (${esc(c.id)}: ${esc(c.what)})`).join("; ")}${corrected.length > 10 ? ` and ${corrected.length - 10} more` : ""}</p>` : ""}
${fixed.length ? `<p class="muted"><b>Fixed since the last test (${fixed.length}):</b> ${fixed.slice(0, 10).map((f) => `${esc(withoutCount(plainText(f.title)))} (${esc(f.id)})`).join("; ")}${fixed.length > 10 ? ` and ${fixed.length - 10} more` : ""}</p>` : ""}
<h2>What was not tested</h2>
${notTestedBox(r)}
${loaded ? `<p class="muted">${loaded} speed reading${loaded === 1 ? " was" : "s were"} taken while many pages loaded at once. ${loaded === 1 ? "It is" : "They are"} in the appendix for information only: the score and the severities use the pages measured on their own (3 runs each, the middle value).</p>` : ""}
${consoleNote ? `<p class="muted"><b>${esc(cut(consoleNote, 400))}</b></p>` : ""}
${tasks.length ? `<h2>Tested like a human: the AI tester's tasks (${tasks.length})</h2><p class="muted">Every task the AI tester did on the site, like a visitor would. What each one checked, step by step with pictures, is in the appendix and the online report.</p>${taskRows ? `<table class="tasks"><tr><th>Task</th><th>Result</th></tr>${taskRows}</table>` : ""}${passedLine}${failedShots ? `<h3>Pictures of the failed tasks</h3><p class="muted">The screen at the step that failed${tasks.filter((t) => t.status === "failed").length > 4 ? " (the first 4; the others are in the appendix)" : ""}.</p><div class="shots">${failedShots}</div>` : ""}` : ""}
<section><h2>Critical and High bugs</h2>${major.length ? major.map((b) => bugBlock(b, opts.artifactsDir)).join("") : "<p>No Critical or High bugs. 🎉</p>"}</section>
<h2>${bugs.length > TOP ? `The other bugs of the top ${TOP}` : "Other bugs"}</h2>${minorRows ? `<p class="muted">"Quick win" means it usually takes under 30 minutes to fix. The full card of each bug (steps to see it, expected and actual, the raw tool output) is in the appendix.</p><table class="minor"><tr><th>Severity</th><th>Bug, what it should be and how to fix it</th><th>Pages</th><th>Effort</th></tr>${minorRows}</table>` : "<p>No other bugs.</p>"}
${rest.length ? `<h2>The other ${rest.length} bugs, by area</h2><p class="muted">Counted here to keep this report short. Each one has its full card in the appendix and in the online report.</p><ul class="restcounts">${restCounts}</ul>` : ""}
${manualBrief(r)}
<footer>Made by ${esc(brand)}. The full bug cards, the raw tool output and the long tables (testing types, WCAG 2.2, cookies, user journeys, picture changes) are in the appendix. Test run ${esc(run.id)}.</footer>
</body></html>`;
}

/** The appendix: the long tables that would make the short report hard to read. */
export function appendixHtml(run: Run, projectName: string, brand = process.env.REPORT_BRAND || "GLV Infotech Solutions", opts: ReportOptions = {}): string {
  const r = run.result!;
  const issues = opts.issues ?? [];
  const bugs = bugList(run, issues, opts.earlier ?? []);
  const hidden = falseAlarms(issues);
  const groups = new Map(groupFindings(r.findings.filter((f) => f.severity !== "info")).filter((g) => !hidden.hides({ key: g.key, rules: rulesOfGroup(g) })).map((g) => [g.key, g] as const));
  // Every bug's full card (the main report shows Medium and Low as one row each), and the raw tool output behind it.
  // Round 12: every bug that has no full card in the main report (Critical and High bugs past its first 8 too).
  const inMain = new Set(bugs.slice(0, 15).filter((b) => b.severity === "critical" || b.severity === "high").slice(0, 5));
  const fullCards = bugs.filter((b) => !inMain.has(b)).map((b) => bugBlock(b, opts.artifactsDir, false)).join("");
  const rawOf = (key: string) => {
    const lines: string[] = [];
    for (const f of groups.get(key)?.items ?? []) for (const l of (f.evidence ?? "").split("\n")) if (l.trim() && !lines.includes(l.trim())) lines.push(l.trim());
    return lines;
  };
  const raw = bugs
    .map((b) => ({ b, lines: rawOf(b.key) }))
    .filter((x) => x.lines.length)
    .map(({ b, lines }) => `<div><b>${esc(b.id)}</b> ${esc(b.title)}<div class="raw">${esc(lines.slice(0, 25).map((l) => (l.length > 300 ? `${l.slice(0, 299)}…` : l)).join("\n"))}${lines.length > 25 ? `\n… and ${lines.length - 25} more lines` : ""}</div></div>`)
    .join("");
  const loaded = r.findings
    .filter((f) => f.underLoad && f.severity === "info")
    .map((f) => `<tr><td>${esc(f.pageUrl)}</td><td>${esc(plainText(f.title))}</td></tr>`)
    .join("");
  const tester = (r.tools ?? []).find((t) => t.id === "ai-tester");
  const TASK_WORD = { passed: "✓ Passed", failed: "✗ Failed", blocked: "Could not test", skipped: "Skipped" } as const;
  // Round 8 (Lucky): the same words as the bug list: a task that needs a person says "Needs manual check".
  const taskWord = (t: { status: keyof typeof TASK_WORD; manual?: boolean; toolError?: boolean }) => (t.toolError ? "Could not test (tool error)" : t.status === "blocked" && t.manual ? "Needs manual check" : TASK_WORD[t.status]);
  const taskRows = (tester?.tasks ?? [])
    .map((t) => {
      const pic = inline(opts.artifactsDir, t.screenshot);
      return `<tr><td>${esc(t.title)}</td><td class="st ${t.status === "failed" ? "fails" : t.status === "passed" ? "passes" : "not-tested"}">${taskWord(t)}</td><td>${t.steps}</td><td>${esc(t.checked)}${pic ? `<br><img class="shot" src="${pic}" alt="Last step of ${esc(t.title)}">` : ""}</td></tr>`;
    })
    .join("");
  const isWeb = r.pages.length > 0 && /^https?:/.test(r.pages[0].url);
  const wcag = isWeb ? wcagReport(r) : null;
  const types = handbookReport(r, run.product ?? "website", TOOLS.map(describeTool));
  const outcomes = checkOutcomes(r);
  const TYPE_TEXT = { fails: "Failed", passes: "Passed", partial: "Partial (some tasks could not be done)", platform: "Passed (done by the platform)", "not-run": "Could not test", "not-connected": "Not connected (optional)", "not-applicable": "Not applicable", off: "Not part of this test", manual: "Needs a person" } as const;
  const typeRows = types.rows
    .map((t) => `<tr><td>${esc(t.section)}</td><td><b>${esc(t.name)}</b></td><td class="st ${t.status === "fails" ? "fails" : t.status === "passes" || t.status === "platform" ? "passes" : t.status === "manual" || t.status === "not-applicable" || t.status === "partial" ? "manual" : "not-tested"}">${TYPE_TEXT[t.status]}${t.findings ? ` (${t.findings})` : ""}</td><td>${t.problems.map(esc).join("<br>") || esc(t.proof ?? (t.ranBy.join(", ") || t.platform || t.manual || t.needs || ""))}${t.problems.length && t.proof ? `<br><span class="muted">${esc(t.proof)}</span>` : ""}</td></tr>`)
    .join("");
  const wcagRows = wcag
    ? wcag.results
        .map((c) => `<tr><td>${c.id}</td><td>${esc(c.name)}</td><td>${c.level}</td><td class="st ${c.status}">${{ fails: "Fails", passes: "No problems found", manual: "Check by hand", "not-tested": "Could not test" }[c.status]}</td><td>${c.problems.map(esc).join("<br>")}</td></tr>`)
        .join("")
    : "";
  const journeys = (r.journeys ?? [])
    .map((j) => `<tr><td>${j.ok ? "✓ Passed" : "✗ Failed"}</td><td>${esc(j.name)}</td><td>${j.steps.filter((s) => s.ok).length} of ${j.total} steps${j.ok ? "" : ` · ${esc(j.steps.at(-1)?.text)}: ${esc(j.steps.at(-1)?.error)}`}</td></tr>`)
    .join("");
  const visual = r.pages
    .filter((p) => p.visual?.desktop?.status === "changed" || p.visual?.phone?.status === "changed")
    .map((p) => `<tr><td>${esc(p.url)}</td><td>${p.visual?.desktop?.changed ?? 0}%</td><td>${p.visual?.phone?.changed ?? 0}%</td></tr>`)
    .join("");
  const cookies = (r.cookies ?? [])
    .map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.domain)}${c.firstParty ? "" : " (other site)"}</td><td>${c.secure ? "✓" : "✗"}</td><td>${c.httpOnly ? "✓" : "✗"}</td><td>${c.sameSite}</td><td>${c.expires ? c.expires.slice(0, 10) : "when closed"}</td></tr>`)
    .join("");
  const OUT = OUTCOME_LABEL;
  const ORDER = ["failed", "could-not-test", "passed", "not-connected", "not-applicable"];
  const checkRows = outcomes.list
    .slice()
    .sort((a, b) => ORDER.indexOf(a.outcome) - ORDER.indexOf(b.outcome))
    .map((o) => `<tr><td>${esc(o.name)}</td><td class="st ${o.outcome === "failed" ? "fails" : o.outcome === "passed" ? "passes" : o.outcome === "could-not-test" ? "not-tested" : "manual"}">${OUT[o.outcome]}${o.bugs ? ` (${o.bugs})` : ""}</td><td>${esc(o.outcome === "not-connected" ? notConnectedWhy(o.why ?? "") : o.why ?? "")}</td></tr>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(projectName)} report appendix</title>
<style>${STYLE}</style></head><body>
<header><div><div class="brand">${esc(brand)}</div><h1>${esc(projectName)}: appendix</h1><div class="muted">${esc(r.startUrl)} · test run ${esc(run.id)}</div></div></header>
<p>The detailed tables behind the short report.</p>
<h2>Testing types</h2><p>These numbers count <b>testing types</b> (${types.rows.length} rows of the testing handbook), not checks: one check can cover several testing types, and one testing type can need several checks, so they differ from the ${outcomes.list.length} checks in the short report.</p>
<p><b>${types.counts.fails}</b> testing types failed · <b>${types.counts.passes + types.counts.platform}</b> passed · ${types.counts.partial ? `<b>${types.counts.partial}</b> partial (some of their tasks could not be done) · ` : ""}<b>${types.counts["not-run"]}</b> could not test this time (a check they need should have run but could not) · <b>${types.counts["not-connected"]}</b> not connected (optional: they need a connection the project does not have) · <b>${types.counts["not-applicable"]}</b> not applicable (the site has nothing for them) · <b>${types.counts.off}</b> not part of this test (their checks were switched off or not chosen) · <b>${types.counts.manual}</b> need a person.${types.cases ? ` ${types.cases.toLocaleString("en-IN")} test cases counted, ${types.casesFailed.toLocaleString("en-IN")} failed.` : ""}</p>
<table><tr><th>Group</th><th>Testing type</th><th>Result</th><th>Details</th></tr>${typeRows}</table>
${
  wcag
    ? `<h2 class="page">WCAG 2.2 level A and AA</h2><p>${wcag.counts.fails} criteria fail · ${wcag.counts.passes} had no problems in the automatic checks · ${wcag.counts.manual} need a person to check · ${wcag.counts["not-tested"]} could not be tested in this run. Automatic checks find about a third to a half of accessibility problems, so a full conformance claim also needs the manual checks.</p>
<table><tr><th>Criterion</th><th>Name</th><th>Level</th><th>Result</th><th>Problems found</th></tr>${wcagRows}</table>`
    : ""
}
${taskRows ? `<h2>Tested like a human: every task of the AI tester</h2><p>Each task with the number of steps it took, what was checked and the picture of its last step.</p><table><tr><th>Task</th><th>Result</th><th>Steps</th><th>What was checked</th></tr>${taskRows}</table>` : ""}
${fullCards ? `<h2 class="page">The other bugs in full</h2><p>The full card of each bug that the short report shows as one row or counts by area: steps to see it, what was expected and what the test saw.</p>${fullCards}` : ""}
${manualSection(r, opts.artifactsDir, 200)}
${raw ? `<h2 class="page">Raw tool output by bug</h2><p>The tool lines behind each bug, as the tools wrote them (the cards above say the same in plain words).</p>${raw}` : ""}
${loaded ? `<h2>Speed measured during the main test (information only)</h2><p>These readings were taken while many pages loaded at once, so the test server itself was busy. They are not counted: the score and the severities use the pages measured on their own (3 runs each, the middle value).</p><table><tr><th>Page</th><th>Reading</th></tr>${loaded}</table>` : ""}
${journeys ? `<h2>User journeys</h2><table>${journeys}</table>` : ""}
${visual ? `<h2>Pages that look different from their approved picture</h2><table><tr><th>Page</th><th>Desktop changed</th><th>Phone changed</th></tr>${visual}</table>` : ""}
${cookies ? `<h2>Cookies the site sets</h2><table><tr><th>Name</th><th>Set by</th><th>Secure</th><th>HttpOnly</th><th>SameSite</th><th>Ends</th></tr>${cookies}</table>` : ""}
<h2 class="page">Every check and its result</h2><p>${outcomes.list.length} checks, the same ${outcomes.list.length} as in the short report: ${outcomes.counts.passed} passed · ${outcomes.counts.failed} found bugs · ${outcomes.counts["could-not-test"]} could not test · ${outcomes.counts["not-connected"]} not connected (optional) · ${outcomes.counts["not-applicable"]} not applicable.</p><table><tr><th>Check</th><th>Result</th><th>Reason</th></tr>${checkRows}</table>
<footer>Made by ${esc(brand)}.</footer>
</body></html>`;
}

/** Prints the report to PDF with our own Chromium. */
export async function reportPdf(html: string): Promise<Buffer> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // Offline: the report has everything inline, and must not fetch anything.
    await page.route("**/*", (route) => (route.request().url().startsWith("data:") ? route.continue() : route.abort()));
    await page.setContent(html, { waitUntil: "load" });
    return await page.pdf({ format: "A4", printBackground: true, margin: { top: "14mm", bottom: "14mm", left: "12mm", right: "12mm" } });
  } finally {
    await browser.close();
  }
}
