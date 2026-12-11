/*
 * Item 20 (Lucky: "run the tool on the public practice sites, and track found bugs, missed bugs and
 * false alarms"): scores one test of a practice site against its answer key in docs/practice-keys/.
 *
 *   node scripts/practice-score.mjs <runId> docs/practice-keys/the-internet.txt [out.json]
 *
 * GLV_API is the tool's address (default http://127.0.0.1:4000). With sign-in on, copy the session
 * cookie from the browser into GLV_COOKIE ("glv_session=..."). "## Section" lines in a key group its
 * bugs (W3C BAD: what a machine can find, and what a person has to judge); "#" lines are notes;
 * "Not a bug:" lines are known-good pages the tool must not report.
 */
import { readFileSync, writeFileSync } from "node:fs";
const [runId, keyFile, out] = process.argv.slice(2);
if (!runId || !keyFile) {
  console.error("Usage: node scripts/practice-score.mjs <runId> <keyFile> [out.json]");
  process.exit(2);
}
const API = (process.env.GLV_API || "http://127.0.0.1:4000").replace(/\/+$/, "");
const headers = { "content-type": "application/json", ...(process.env.GLV_COOKIE ? { cookie: process.env.GLV_COOKIE } : {}) };
const get = async (p) => (await fetch(`${API}${p}`, { headers })).json();
const raw = readFileSync(keyFile, "utf8").split(/\r?\n/);
let section = "Bugs";
const lines = [];
const sectionOf = new Map();
for (const l of raw) {
  const t = l.trim();
  if (/^##\s/.test(t)) { section = t.replace(/^##\s*/, ""); continue; }
  if (/^#/.test(t) || !t) continue;
  lines.push(t);
  sectionOf.set(t, /^not a bug/i.test(t) ? "Known good" : section);
}
const res = await fetch(`${API}/api/runs/${runId}/human-compare`, { method: "POST", headers, body: JSON.stringify({ kind: "key", tester: "Answer key", text: lines.join("\n") }) });
const { compare } = await res.json();
const bugsRes = await get(`/api/runs/${runId}/bugs`);
const bugs = Array.isArray(bugsRes) ? bugsRes : bugsRes.bugs ?? [];
const byId = new Map(bugs.map((b) => [b.id, b]));
const run = await get(`/api/runs/${runId}`);
const manual = run.result?.manual ?? [];
const lineOf = (h) => lines.find((l) => l.includes(h.text.slice(0, 40))) ?? h.text;
const sec = {};
for (const l of lines) { const s = sectionOf.get(l); sec[s] ??= { total: 0, found: 0 }; sec[s].total++; }
for (const b of compare.both) sec[sectionOf.get(lineOf(b.human))].found++;
const report = {
  counts: compare.counts,
  sections: sec,
  found: compare.both.map((b) => ({ key: `${b.human.page ?? ""} ${b.human.text}`, bug: `${b.bug.title} (${b.bug.severity})` })),
  missed: compare.onlyHuman.map((h) => `${sectionOf.get(lineOf(h))}: ${h.page ?? ""} ${h.text}`),
  falseAlarms: compare.falseAlarms.map((f) => ({ key: `${f.human.page ?? ""} ${f.human.text}`, bug: `${f.bug.title} (${f.bug.severity})` })),
  notOnKey: compare.onlyTool.map((b) => { const x = byId.get(b.id); return `${b.severity} | ${b.title} | ${(x?.pages ?? []).slice(0, 4).map((p) => p.replace(/^https?:\/\/[^/]+/, "")).join(" ")}${(x?.pages?.length ?? 0) > 4 ? ` +${x.pages.length - 4}` : ""}`; }),
  manual: manual.map((m) => `${m.title} | ${(m.pageUrl ?? "").replace(/^https?:\/\/[^/]+/, "")}`),
  score: run.result?.score, status: run.status,
};
if (out) writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ counts: report.counts, sections: report.sections }, null, 1));
console.log("MISSED:\n " + report.missed.join("\n "));
console.log("FALSE ALARMS:\n " + report.falseAlarms.map((f) => `${f.key} <- ${f.bug}`).join("\n "));
console.log(`NOT ON KEY (${report.notOnKey.length}):\n ` + report.notOnKey.join("\n "));
console.log(`MANUAL (${report.manual.length}):\n ` + report.manual.join("\n "));
