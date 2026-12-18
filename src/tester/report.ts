import { finding } from "../runner/finding.js";
import type { Finding, Severity } from "../types.js";
import { TOOL_ERROR_TEXT } from "./flows.js";
import type { CaseKind, CaseResult, TesterReport } from "./types.js";

/*
 * Report: each failed case becomes an issue with everything a developer needs to see it for
 * themselves: steps, expected vs actual, the page, the screenshot of the moment it went wrong,
 * the output file, the network log, and how sure the test is. The human-eye review adds its
 * problems as issues too, marked as an AI opinion (low confidence) so nobody mistakes them for
 * a measured failure.
 */

const CATEGORY: Partial<Record<CaseKind, Finding["category"]>> = {
  "login-wrong-password": "security",
  "signup-validation": "security",
  "signed-out-blocked": "security",
  "role-access": "security",
  // Round 12 (B14): typed tags that become HTML, or a quote that breaks the database query.
  "search-hostile": "security",
};

const cap = (s: Severity, max: Severity): Severity => {
  const order: Severity[] = ["critical", "high", "medium", "low", "info"];
  return order[Math.max(order.indexOf(s), order.indexOf(max))];
};

/**
 * Round 8 (Lucky: "for every failed or blocked test, attach a screenshot, the actual page message,
 * and the console and network result"): the same three evidence lines on every failed or blocked
 * task, also when there was nothing to see (that is a result too).
 */
export function caseEvidence(c: CaseResult): string[] {
  // A task that never opened a page (not applicable, no login given) has nothing to show.
  if (!c.steps.length && !c.har) return [];
  const said = (c.messages ?? []).filter(Boolean);
  const calls = c.failedRequests.filter((x) => !/^(301|302|303|304|307|308)\b/.test(x));
  return [
    said.length ? `What the page said: ${said.slice(0, 3).map((m) => `"${m.replace(/\s+/g, " ").slice(0, 200)}"`).join(" | ")}` : "What the page said: nothing (no message, alert or error text showed).",
    c.consoleErrors.length ? `Browser console: ${c.consoleErrors.length} error${c.consoleErrors.length === 1 ? "" : "s"}: ${c.consoleErrors.slice(0, 2).map((x) => x.slice(0, 200)).join(" | ")}` : "Browser console during this task: no errors in the test browser (consent-only tags on every page are checked separately, in a clean Chrome after accepting the cookie banner).",
    calls.length ? `Network: ${calls.length} call${calls.length === 1 ? "" : "s"} failed: ${calls.slice(0, 3).join(" | ")}` : `Network: no failed calls${c.har ? " (the full network log is attached)" : ""}.`,
  ];
}

/** The files a developer opens for a task: the output files, their previews, the network log and the accessibility tree. */
function caseFiles(c: CaseResult): { label: string; file: string }[] {
  return [
    ...c.outputs.map((o) => ({ label: `Output file: ${o.name} (${o.type.toUpperCase()})`, file: o.file })),
    ...c.outputs.flatMap((o) => (o.previews ?? []).map((p, i) => ({ label: `Output page ${i + 1} preview`, file: p }))),
    ...(c.har ? [{ label: "Network log (HAR)", file: c.har }] : []),
    ...(c.tree ? [{ label: "Accessibility tree at the end", file: c.tree }] : []),
  ];
}

function caseFinding(c: CaseResult): Finding {
  const last = [...c.steps].reverse().find((s) => s.screenshot);
  const bad = c.steps.find((s) => !s.ok);
  const files = caseFiles(c);
  const evidence = [
    ...caseEvidence(c),
    ...c.outputs.flatMap((o) => o.checks.map((k) => `${k.ok ? "✓" : "✗"} ${k.text}`)),
    ...(c.note ? [c.note] : []),
  ].join("\n");
  return {
    ...finding({
      category: CATEGORY[c.kind] ?? "functional",
      rule: `ai-tester:${c.kind}`,
      severity: c.by === "ai" && c.confidence === "low" ? cap(c.severity, "medium") : c.severity,
      title: `${c.title}: failed`,
      detail: `${c.why} ${c.actual}`,
      pageUrl: c.url,
      evidence: evidence || undefined,
    }),
    steps: c.steps.map((s) => `${s.text}${s.ok ? "" : c.actual.startsWith(TOOL_ERROR_TEXT) ? ` (${TOOL_ERROR_TEXT})` : ` (failed: ${s.error})`}`),
    expected: c.expected,
    actual: c.actual,
    ...((bad ?? last)?.screenshot ? { screenshot: (bad ?? last)?.screenshot } : {}),
    ...(files.length ? { files } : {}),
    confidence: c.confidence,
    reproduced: { tries: c.tries, failed: c.failures },
    ...(c.confirmedBy ? { confirmedBy: c.confirmedBy } : {}),
  };
}

/**
 * A case the test could not do (it could not find, fill, click or get an answer) or could not be
 * sure of: "Needs manual check", with steps for a person (round 6). Cases stopped by safe mode, or
 * not tried because a button waits for a file, are not the site's problem and stay out.
 */
function caseManual(c: CaseResult): Finding | null {
  // Round 8 (Lucky): every task the table shows as "Could not test" or "Needs manual check" is in
  // the bug list's manual section too, with the same words (not scored, not a bug).
  if (c.status !== "blocked") return null;
  // Round 11 (Lucky C1): our own program error is not the site's, and not a person's job: it stays in
  // the task list as "Could not test (tool error)" and in GLV's log, out of the bug list.
  if (c.actual.startsWith(TOOL_ERROR_TEXT)) return null;
  // "Needs manual check: Could not test (email verification needed)" is a could-not-test (round 9).
  const kind = /^Needs manual check/i.test(c.actual) && !/Could not test/i.test(c.actual) ? "not-confirmed" : "could-not-test";
  const steps = [
    ...c.steps.filter((s) => !/^(Take a picture|Wait \d)/i.test(s.text)).slice(0, 2).map((s) => s.text),
    `Check that: ${c.expected.replace(/\.$/, "")}.`,
  ].slice(0, 3);
  // The picture of the step that could not be done, else the last one.
  const shot = (c.steps.find((s) => !s.ok && s.screenshot) ?? [...c.steps].reverse().find((s) => s.screenshot))?.screenshot;
  const files = caseFiles(c);
  return {
    ...finding({ category: CATEGORY[c.kind] ?? "functional", rule: `ai-tester:${c.kind}`, severity: c.severity, title: c.title, detail: `${c.why} ${c.actual}`, pageUrl: c.url, evidence: caseEvidence(c).join("\n") }),
    steps: c.steps.map((s) => `${s.text}${s.ok ? "" : ` (could not: ${s.error})`}`),
    expected: c.expected,
    actual: c.actual,
    ...(shot ? { screenshot: shot } : {}),
    ...(files.length ? { files } : {}),
    manual: { kind, why: c.actual.replace(/^Needs manual check: /i, "Needs manual check: "), steps },
  };
}

export function findingsFrom(r: TesterReport): Finding[] {
  // A requirement that failed because another task failed is that task's bug: reported once, by it.
  const out: Finding[] = r.cases.filter((c) => c.status === "failed" && !c.linkedTo?.length).map(caseFinding);
  for (const c of r.cases) {
    const m = caseManual(c);
    if (m) out.push(m);
  }
  // A server error during a task that otherwise passed is still a bug a user would hit.
  for (const c of r.cases.filter((x) => x.status === "passed")) {
    const fives = c.failedRequests.filter((x) => /^5\d\d/.test(x));
    if (!fives.length) continue;
    out.push({
      ...finding({ category: "functional", rule: "ai-tester:server-error-during-task", severity: "high", title: `A server error happened during "${c.title}"`, detail: `The task looked fine on screen, but the site's server failed on ${fives.length} call(s) while doing it. Something behind the page is broken.`, pageUrl: c.url, evidence: fives.slice(0, 5).join("\n") }),
      steps: c.steps.map((s) => s.text),
      expected: "Every call the page makes succeeds.",
      actual: fives[0],
      ...(c.har ? { files: [{ label: "Network log (HAR)", file: c.har }] } : {}),
      confidence: "high",
    });
  }
  r.reviews.forEach((v, i) => {
    for (const issue of v.issues) {
      out.push({
        ...finding({
          category: "functional",
          rule: v.by === "ai" ? "ux:ai-review" : "ux:review",
          severity: v.by === "ai" ? cap(issue.severity, "medium") : issue.severity,
          title: issue.title,
          detail: `${issue.why} Fix: ${issue.fix}${v.by === "ai" ? " (An AI reviewer's opinion from the screenshots: check it by eye.)" : ""}`,
          pageUrl: v.url,
        }),
        screenshot: `tool-ai-tester-review-${i + 1}-desktop.jpg`,
        files: [{ label: "Phone view", file: `tool-ai-tester-review-${i + 1}-phone.jpg` }],
        confidence: v.by === "ai" ? "low" : "high",
      });
    }
    const missing = Object.entries(v.trust).filter(([, ok]) => !ok).map(([k]) => k);
    if (i === 0 && missing.length >= 2) {
      out.push({
        ...finding({
          category: "functional",
          rule: "ux:trust-signals",
          severity: "low",
          title: `Few trust signals: no ${missing.join(", ")}`,
          detail: "Visitors look for contact details, an about page, reviews and policies before they buy, sign up or upload files. Add the missing ones, linked from the footer.",
          pageUrl: v.url,
        }),
        confidence: "medium",
      });
    }
  });
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The AI tester's own page: every case, its steps with pictures, and the output files. */
export function testerHtml(r: TesterReport): string {
  const count = (s: string) => r.cases.filter((c) => c.status === s).length;
  const badge = (s: string, actual = "") => `<span class="b ${s}">${actual.startsWith(TOOL_ERROR_TEXT) ? TOOL_ERROR_TEXT : s === "passed" ? "Passed" : s === "failed" ? "Failed" : s === "blocked" ? (/^Needs manual check/i.test(actual) ? "Needs manual check" : "Could not test") : /^Not applicable/i.test(actual) ? "Not applicable" : "Skipped"}</span>`;
  const cases = r.cases
    .map(
      (c) => `<details class="case ${c.status}"${c.status === "failed" ? " open" : ""}>
<summary>${badge(c.status, c.actual)} <strong>${esc(c.title)}</strong> <span class="m">${c.by === "ai" ? "AI case" : "built-in flow"}${c.status === "failed" ? ` · ${c.severity} · ${c.confidence} confidence (failed ${c.failures} of ${c.tries})` : ""}</span></summary>
<p class="m">${esc(c.why)}</p>
<p><b>Expected:</b> ${esc(c.expected)}<br><b>Actual:</b> ${esc(c.actual)}</p>
<p class="m">Page: <a href="${esc(c.url)}" target="_blank" rel="noreferrer">${esc(c.url)}</a></p>
${c.steps.length ? `<ol class="steps">${c.steps.map((s) => `<li class="${s.ok ? "" : c.actual.startsWith(TOOL_ERROR_TEXT) ? "tool" : "bad"}">${esc(s.text)}${s.thought ? `<div class="m">Thinking: ${esc(s.thought)}</div>` : ""}${s.error ? (c.actual.startsWith(TOOL_ERROR_TEXT) && !s.ok ? `<div class="m">${TOOL_ERROR_TEXT}: GLV's test stopped here with a program error (${esc(s.error.slice(0, 160))}). Not a bug of the site.</div>` : `<div class="err">${esc(s.error)}</div>`) : ""}${s.screenshot ? `<a href="${s.screenshot}" target="_blank"><img loading="lazy" src="${s.screenshot}" alt="After step ${s.n}"></a>` : ""}</li>`).join("")}</ol>` : ""}
${c.outputs.map((o) => `<div class="out"><b>Output:</b> <a href="${o.file}" download>${esc(o.name)}</a> (${o.type.toUpperCase()}${o.pages ? `, ${o.pages} page(s)` : ""}${o.pageSizes ? `, ${esc(o.pageSizes.join(", "))}` : ""})<ul>${o.checks.map((k) => `<li class="${k.ok ? "ok" : "bad"}">${k.ok ? "✓" : "✗"} ${esc(k.text)}</li>`).join("")}</ul>${(o.previews ?? []).map((p) => `<img class="pv" src="${p}" alt="Output page">`).join("")}</div>`).join("")}
${c.status === "failed" || c.status === "blocked" ? `<ul class="ev">${caseEvidence(c).map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : `${c.consoleErrors.length ? `<p class="err">Browser errors: ${esc(c.consoleErrors.slice(0, 5).join(" | "))}</p>` : ""}
${c.failedRequests.length ? `<p class="err">Failed calls: ${esc(c.failedRequests.slice(0, 5).join(" | "))}</p>` : ""}`}
${c.tracking?.length ? `<p class="m">Tracking seen: ${esc(c.tracking.join(", "))}</p>` : ""}
${c.note ? `<p class="m">${esc(c.note)}</p>` : ""}
<p class="m">${c.har ? `<a href="${c.har}" download>Network log (HAR)</a>` : ""} ${c.tree ? ` · <a href="${c.tree}" target="_blank">Accessibility tree</a>` : ""}</p>
</details>`,
    )
    .join("\n");
  const reviews = r.reviews
    .map(
      (v, i) => `<div class="rev"><img src="tool-ai-tester-review-${i + 1}-desktop.jpg" alt="Desktop"><img class="ph" src="tool-ai-tester-review-${i + 1}-phone.jpg" alt="Phone"><div><b>${esc(v.url)}</b> <span class="m">(${v.by === "ai" ? "AI reviewer" : "GLV rules"})</span>
<p>"${esc(v.firstImpression)}"</p>
<p class="m">Purpose clear: ${v.purposeClear === null ? "?" : v.purposeClear ? "yes" : "no"} · Main button obvious: ${v.ctaObvious === null ? "?" : v.ctaObvious ? "yes" : "no"} · Menu clear: ${v.navClear === null ? "?" : v.navClear ? "yes" : "no"} · Trust: ${Object.entries(v.trust).map(([k, ok]) => `${k} ${ok ? "✓" : "✗"}`).join(", ")}</p>
${v.issues.length ? `<ul>${v.issues.map((x) => `<li><b>${esc(x.title)}</b> (${x.severity}): ${esc(x.why)} <i>Fix: ${esc(x.fix)}</i></li>`).join("")}</ul>` : "<p>No problems seen.</p>"}</div></div>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI tester report</title>
<style>
:root{--bg:#fff;--fg:#1d2330;--m:#5d6677;--line:#e3e6ec;--ok:#147a3d;--bad:#b42318;--card:#f7f8fa}
@media (prefers-color-scheme:dark){:root{--bg:#14171c;--fg:#e8eaee;--m:#9aa3b2;--line:#2a2f38;--ok:#4ec27f;--bad:#ff7b72;--card:#1b1f26}}
body{font:15px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--fg);margin:0 auto;max-width:1100px;padding:16px}
h1{font-size:22px;margin:0 0 4px}.m{color:var(--m);font-size:13px}a{color:inherit}
.sum{display:flex;gap:12px;flex-wrap:wrap;margin:12px 0}.sum div{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:8px 14px}
.case{border:1px solid var(--line);border-radius:8px;margin:8px 0;padding:8px 12px;background:var(--card)}.case.failed{border-left:4px solid var(--bad)}.case.passed{border-left:4px solid var(--ok)}
summary{cursor:pointer}.b{font-size:12px;font-weight:600;padding:2px 8px;border-radius:10px;border:1px solid var(--line)}.b.passed{color:var(--ok)}.b.failed{color:var(--bad)}
.steps{padding-left:20px}.steps li{margin:8px 0}.steps img{display:block;max-width:360px;width:100%;border:1px solid var(--line);border-radius:4px;margin-top:4px}
.ev{margin:6px 0;padding-left:18px;font-size:13px}.bad,.err{color:var(--bad)}.ok{color:var(--ok)}.out{border-top:1px dashed var(--line);padding-top:6px}.pv{height:120px;border:1px solid var(--line);margin:4px}
.rev{display:flex;gap:12px;flex-wrap:wrap;border:1px solid var(--line);border-radius:8px;padding:10px;margin:8px 0}.rev img{width:320px;max-width:100%;border:1px solid var(--line)}.rev img.ph{width:120px}.rev>div{flex:1;min-width:240px}
</style></head><body>
<h1>Tested like a human</h1>
<div class="m">${esc(r.site.startUrl)} · ${esc(r.site.purpose)} · brain: ${esc(r.brain)} · ${r.safeMode ? "safe mode (no real orders, enquiries or payments)" : r.testCopy ? "test copy (records created, changed and deleted, then cleaned up; never orders or payments)" : "forms were sent (test or own site)"}</div>
${r.signIn ? (r.signIn.ok ? `<p class="m"><b>Signed in and checked in this test</b>${r.signIn.how ? ` (${esc(r.signIn.how)})` : ""}: ${r.signIn.pages ?? 0} signed-in page(s) tested.</p>` : `<p class="err"><b>Sign-in failed: signed-in tasks not run.</b> ${esc(r.signIn.error ?? "")}</p>`) : ""}
${r.leftovers?.length ? `<p class="err"><b>Left on the test copy, clean up by hand:</b> ${esc(r.leftovers.join(" "))}</p>` : ""}
<div class="sum"><div><b>${count("failed")}</b> failed</div><div><b>${count("passed")}</b> passed</div><div><b>${count("blocked")}</b> could not test or need a manual check</div><div><b>${count("skipped")}</b> skipped</div><div><b>${r.site.pages.length}</b> pages explored</div></div>
${r.changes ? `<p><b>Since the last AI test:</b> ${r.changes.newFailures.length} new failure(s), ${r.changes.nowPassing.length} now passing, ${r.changes.stillFailing.length} still failing.</p>` : ""}
${r.notes.map((n) => `<p class="m">${esc(n)}</p>`).join("")}
<h2>Test cases</h2>${cases || "<p>No test cases.</p>"}
<h2>First-time visitor review</h2>${reviews || "<p>Not run.</p>"}
<h2>What the explorer found</h2><ul>${r.site.pages.map((p) => `<li><a href="${esc(p.url)}" target="_blank">${esc(p.url)}</a>: ${esc(p.kind)}, ${esc(p.purpose)}${p.components.length ? ` <span class="m">(${esc(p.components.map((c) => c.label).join("; "))})</span>` : ""}</li>`).join("")}</ul>
</body></html>`;
}
