import { useEffect, useState } from "react";
import type { Bug } from "../../../src/bugs.ts";
import { ranLine } from "../../../src/outcomes.ts";
import { MANUAL_LABEL } from "../../../src/manual-checks.ts";
import type { HumanCompare } from "../../../src/human-compare.ts";
import { api, type BugsInfo, type KeyRelease } from "../api.ts";
import { plural } from "../lib.ts";

/**
 * The bug list a client opens: each bug once, in one simple format (where, steps, expected and
 * actual, picture, how to fix), with New / Came back / Fixed against the last test, a "Mark as
 * false alarm" button, and the CSV or JSON to import into Jira or Linear.
 */
const SEV = { critical: "Critical", high: "High", medium: "Medium", low: "Low" } as const;
const VIEW = { phone: "phone, 390 px wide", tablet: "tablet, 820 px wide", desktop: "desktop" } as const;
const shotCaption = (b: Bug) => (b.screenshotKind === "bug" ? `Picture of the bug (${VIEW[b.view ?? "desktop"]}), the problem outlined in red` : `The page where it was found (${VIEW[b.view ?? "desktop"]})`);

export function BugsTab({ runId, hasProject }: { runId: string; hasProject: boolean }) {
  const [data, setData] = useState<BugsInfo | null>(null);
  const [error, setError] = useState("");
  const [sev, setSev] = useState<"all" | Bug["severity"]>("all");
  const [quick, setQuick] = useState(false);
  const load = () =>
    api
      .bugs(runId)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    load();
  }, [runId]);
  if (error) return <div className="card error">{error}</div>;
  if (!data) return <div className="loading">Loading…</div>;
  const count = (s: Bug["severity"]) => data.bugs.filter((b) => b.severity === s).length;
  const shown = data.bugs.filter((b) => (sev === "all" || b.severity === sev) && (!quick || b.quickWin));
  const o = data.outcomes;
  return (
    <section className="bugs-tab">
      <div className="card bugs-head">
        <div className="bugs-sevs">
          {(["critical", "high", "medium", "low"] as const).map((s) => (
            <button key={s} className={`bugs-sev ${s} ${sev === s ? "active" : ""}`} onClick={() => setSev(sev === s ? "all" : s)}>
              <b>{count(s)}</b>
              {SEV[s]}
            </button>
          ))}
        </div>
        <div className="bugs-meta">
          <div>
            <strong>{plural(data.bugs.length, "bug")}</strong>, each counted once with the pages it is on.
            {data.manual.length > 0 && <span> {data.manual.length} more need a manual check (not bugs, not in the score).</span>}
            {data.since ? (
              <span className="muted">
                {" "}
                Since the last test of this site{data.lastTestAt ? ` (${new Date(data.lastTestAt).toLocaleDateString("en-IN", { dateStyle: "medium" })})` : ""}: {data.since.new} new{data.since.newPage ? ` (${data.since.newPage} on pages tested for the first time)` : ""}, {data.since.still} still open, {data.since.cameBack} came back, {data.since.fixed} fixed (after 2 clean tests)
                {data.since.notFound ? `, ${data.since.notFound} not found this time (fixed after one more clean test)` : ""}
                {data.since.notRetested ? `, ${data.since.notRetested} not re-tested (this test did not open their page)` : ""}
                {data.since.falseAlarms ? `, ${data.since.falseAlarms} removed (marked as a false alarm)` : ""}
                {data.since.corrected ? `, ${data.since.corrected} removed (false alarm: the tool's check was corrected or now shows it as information, nothing was fixed on the site)` : ""}
                {data.since.unsure ? `, ${data.since.unsure} could not be confirmed this time (not counted as fixed)` : ""} (matched by bug ID).
              </span>
            ) : (
              <span className="muted"> First test of this site.</span>
            )}
            {data.score.cap && (
              <div className="capline">
                <strong>
                  Score {data.score.cap.score}, capped to {data.score.overall}
                </strong>{" "}
                because of {plural(data.score.cap.by.length, "verified Critical bug")} ({data.score.cap.by.slice(0, 3).join("; ")}). Fix it or mark it as a false alarm and the score goes back to {data.score.cap.score}.
              </div>
            )}
          </div>
          <div className="bugs-downloads">
            <a className="btn small" href={`/api/runs/${runId}/bugs.csv`} download>
              Download CSV (Jira, Linear)
            </a>
            <a className="btn small ghost" href={`/api/runs/${runId}/bugs.json`} download>
              JSON
            </a>
            <button className={`pill ${quick ? "active" : ""}`} onClick={() => setQuick(!quick)}>
              Quick wins only
            </button>
          </div>
        </div>
      </div>

      <div className="bug-cards">
        {shown.map((b) => (
          <BugCard key={b.key} b={b} runId={runId} canMark={hasProject && !!b.issueId} onChange={load} />
        ))}
        {shown.length === 0 && <div className="card good-card">No bugs here.</div>}
      </div>

      {data.manual.length > 0 && (
        <div className="card manual-box">
          <strong>Needs manual check ({data.manual.length})</strong>
          <div className="muted small">
            The test could not confirm these by a second, different check, or could not do the step at all. They are not bugs and not in the score: a person can check each one with the steps below.
          </div>
          {data.manual.slice(0, 40).map((m, i) => (
            <div key={i} className="manual-item">
              <div>
                <span className="change-tag manual">{MANUAL_LABEL[m.kind]}</span> <b>{m.title}</b>{" "}
                <span className="muted small">({SEV[m.severity as Bug["severity"]] ?? "Info"} if a person confirms it)</span>
              </div>
              <div className="bug-where">
                <span className="stat-label">Where</span>
                <a href={m.pageUrl} target="_blank" rel="noreferrer">
                  {m.pageUrl}
                </a>
              </div>
              <div className="muted small">{m.why}</div>
              {m.evidence && m.evidence.length > 0 && (
                <>
                  <div className="stat-label">What the test saw</div>
                  <ul className="small">
                    {m.evidence.map((s, j) => (
                      <li key={j}>{s}</li>
                    ))}
                  </ul>
                </>
              )}
              <div className="stat-label">To check it</div>
              <ol>
                {m.steps.map((s, j) => (
                  <li key={j}>{s}</li>
                ))}
              </ol>
              {m.screenshot && <img className="bug-shot" src={api.artifact(runId, m.screenshot)} alt="What the test saw" loading="lazy" />}
            </div>
          ))}
          {data.manual.length > 40 && <div className="muted small">and {data.manual.length - 40} more</div>}
        </div>
      )}

      {data.fixed.length > 0 && (
        <div className="card fixed-box">
          <strong>Fixed since the last test ({data.fixed.length})</strong>
          <ul>
            {data.fixed.slice(0, 30).map((f) => (
              <li key={f.ref}>
                <span className="change-tag fixed">Fixed</span> {f.title} {f.ref && <span className="muted small">{f.ref}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card small-box">
        <strong>What was not tested</strong>
        <div className="ranline">
          <b>{ranLine(o.counts)}.</b> A check that does not fit this site says "Not applicable": it is not a bug and does not count in the score.
        </div>
        <div className="muted small">
          {o.total} checks were switched on for this test (each counted once): {o.counts.passed} passed · {o.counts.failed} found bugs · {o.counts["could-not-test"]} could not test · {o.counts["not-connected"]} not connected (optional, never makes a score partial) ·{" "}
          {o.counts["not-applicable"]} not applicable to this site
        </div>
        {o.notTested.length > 0 && (
          <ul>
            {o.notTested.slice(0, 12).map((x, i) => (
              <li key={i}>
                <b>{x.name}</b>: {x.why}
              </li>
            ))}
            {o.notTested.length > 12 && <li className="muted">and {o.notTested.length - 12} more</li>}
          </ul>
        )}
        {o.notConnected.length > 0 && (
          <div className="muted small">
            Not connected (optional): {o.notConnected.map((x) => x.name).join(", ")}. {o.notConnected[0].why}
          </div>
        )}
        {o.notApplicable.length > 0 && (
          <div className="muted small">
            Not applicable: {o.notApplicable.slice(0, 15).map((x) => x.name).join(", ")}
            {o.notApplicable.length > 15 ? ` and ${o.notApplicable.length - 15} more` : ""}.
          </div>
        )}
      </div>

      <HumanCompareCard runId={runId} />

      {data.falseAlarms.length > 0 && (
        <div className="card false-box">
          <strong>Removed ({data.falseAlarms.length})</strong>
          <div className="muted small">Marked by your team: left out of the bug list, the score and the report, in this test and the next ones. They are never shown as "Fixed".</div>
          <ul>
            {data.falseAlarms.map((f) => (
              <li key={f.key}>
                <span className="change-tag false">{f.kind === "intended-public" ? "Intended public" : "Removed"}</span> {f.title} {f.ref && <span className="muted small">{f.ref}</span>}
                <div className="muted small">
                  {f.reason ? `Why: ${f.reason}. ` : ""}
                  {f.pages.length ? `On ${f.pages.slice(0, 2).join(", ")}${f.pages.length > 2 ? ` and ${f.pages.length - 2} more` : ""}. ` : ""}
                  {f.by ? `Marked by ${f.by}${f.at ? ` on ${new Date(f.at).toLocaleDateString("en-IN", { dateStyle: "medium" })}` : ""}.` : ""}{" "}
                  <button className="btn small ghost" onClick={() => api.falseAlarm(runId, f.key, "", true).then(load).catch((e: Error) => setError(e.message))}>
                    Put back
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function BugCard({ b, runId, canMark, onChange }: { b: Bug; runId: string; canMark: boolean; onChange: () => void }) {
  const [open, setOpen] = useState(b.severity === "critical" || b.severity === "high");
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className={`card bug-card sev-${b.severity}`}>
      <button className="bug-head" onClick={() => setOpen(!open)}>
        <span className={`sev-badge ${b.severity}`}>{SEV[b.severity]}</span>
        <span className="bug-title">{b.title}</span>
        {b.change === "new" && <span className="change-tag new">{b.newPage ? "New (page tested for the first time)" : "New (page tested before)"}</span>}
        {b.change === "came-back" && <span className="change-tag back">Came back</span>}
        {b.change === "still" && <span className="change-tag still">Still open</span>}
        {b.quickWin && <span className="change-tag quick">Quick win</span>}
        {b.envDependent && <span className="change-tag env">Environment dependent</span>}
        {b.underLoad && <span className="change-tag env">Measured under load</span>}
        {b.openRuns && <span className="change-tag still">Open for {b.openRuns} runs</span>}
        <span className="muted small">
          {plural(b.pages.length, "page")} · <span className="nowrap">{b.id}</span>
        </span>
      </button>
      {open && (
        <div className="bug-body">
          <p>{b.why}</p>
          <div className="bug-where">
            <span className="stat-label">Where</span>
            {b.pages.slice(0, 6).map((p) => (
              <a key={p} href={p} target="_blank" rel="noreferrer">
                {p}
              </a>
            ))}
            {b.pages.length > 6 && <span className="muted small">and {b.pages.length - 6} more</span>}
          </div>
          <div className="stat-label">Steps to see it</div>
          <ol className="bug-steps">
            {b.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
          <div className={`exp-act${b.measured ? " three" : ""}`}>
            <div>
              <div className="stat-label">Expected</div>
              <div>{b.expected}</div>
            </div>
            <div>
              <div className="stat-label">Actual</div>
              <div className="bad">{b.actual}</div>
            </div>
            {b.measured && (
              <div>
                <div className="stat-label">Measured</div>
                <div>{b.measured}</div>
              </div>
            )}
          </div>
          {b.parts && (
            <ul className="bug-parts">
              {b.parts.map((p) => (
                <li key={p.name}>
                  <b>{p.name}</b>: {p.value}
                  {p.expected && p.expected.length <= 40 && !b.expected.includes(p.expected) && <span className="muted"> (should be {p.expected})</span>}
                  {p.pages > 1 && <span className="muted"> · {plural(p.pages, "page")}</span>}
                </li>
              ))}
            </ul>
          )}
          {b.found && !b.measured && !b.parts && !b.actual.includes(b.found.split("\n")[0]) && <pre className="bug-found">{b.found}</pre>}
          {b.template && <div className="muted small">One fix for all pages: the same element is on {b.pages.length} pages (it is part of the site template).</div>}
          {b.envDependent && <div className="muted small">Environment dependent: measured on the test server, which has no graphics card, so a visitor's phone or computer may do better. Shown for information, not counted in the score.</div>}
          {b.screenshot && (
            <figure className="bug-figure">
              <img className={`bug-shot${b.view === "phone" ? " phone" : ""}`} src={api.artifact(runId, b.screenshot)} alt={shotCaption(b)} loading="lazy" />
              <figcaption className="muted small">{shotCaption(b)}</figcaption>
            </figure>
          )}
          <div className="bug-fix">
            <span className="stat-label">How to fix</span> {b.fix}
            <span className="muted small"> · {b.effort === "minutes" ? "under 30 minutes" : b.effort === "hours" ? "a few hours" : "a few days"}</span>
          </div>
          {canMark && !asking && (
            <button className="btn small ghost" onClick={() => setAsking(true)}>
              Mark as false alarm
            </button>
          )}
          {canMark && !asking && b.maybePublic && (
            <button
              className="btn small ghost"
              disabled={busy}
              title="This host is meant to be open to everyone (for example a public demo gallery). It is remembered and left out of the next tests."
              onClick={async () => {
                setBusy(true);
                await api.falseAlarm(runId, b.key, "", false, "intended-public").catch(() => {});
                setBusy(false);
                onChange();
              }}
            >
              Mark as intended public
            </button>
          )}
          {asking && (
            <div className="false-alarm">
              <input placeholder="Why is it not a real bug? (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
              <button
                className="btn small primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  await api.falseAlarm(runId, b.key, reason).catch(() => {});
                  setBusy(false);
                  onChange();
                }}
              >
                Mark as false alarm
              </button>
              <button className="btn small ghost" onClick={() => setAsking(false)}>
                Cancel
              </button>
              <div className="muted small">The check, the page and your reason are remembered: it leaves the bug list, the score, the PDF and the CSV, in this test and the next ones, and shows as "False alarm", never "Fixed".</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Round 7 (Lucky, item 18): the tool against one human tester on the same site. Paste the human
 * tester's bug list (one bug per line, with the page when they have it): the card shows what both
 * found, what only the human found (the tool missed it) and what only the tool found.
 */
function HumanCompareCard({ runId }: { runId: string }) {
  const [cmp, setCmp] = useState<HumanCompare | null>(null);
  const [releases, setReleases] = useState<KeyRelease[]>([]);
  const [open, setOpen] = useState(false);
  const [tester, setTester] = useState("");
  const [text, setText] = useState("");
  // Round 10 (Lucky: "a known-bug test site with an answer key"): the same box takes an answer key.
  const [kind, setKind] = useState<"human" | "key">("human");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api
      .humanCompare(runId)
      .then((r) => {
        setCmp(r.compare);
        setReleases(r.perRelease ?? []);
      })
      .catch(() => {});
  }, [runId]);
  const save = (t: string) => {
    setBusy(true);
    setError("");
    api
      .saveHumanList(runId, tester, t, kind)
      .then((r) => {
        setCmp(r.compare);
        setReleases(r.perRelease ?? []);
        setOpen(false);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const edit = () => {
    if (cmp) {
      setTester(cmp.tester);
      setKind(cmp.kind ?? "human");
      const line = (h: HumanCompare["onlyHuman"][number]) => `${h.good ? "Not a bug: " : ""}${h.page ? `${h.text} ${h.page}` : h.text}`;
      const good = (cmp.falseAlarms ?? []).map((x) => x.human).filter((h, i, a) => a.indexOf(h) === i);
      setText([...cmp.both.map((x) => x.human), ...cmp.onlyHuman, ...good].map(line).join("\n"));
    }
    setOpen(true);
  };
  const key = (cmp?.kind ?? kind) === "key";
  const who = cmp ? (key ? "the answer key" : cmp.tester) : "";
  const alarms = cmp?.falseAlarms ?? [];
  return (
    <div className="card human-compare">
      <strong>Compare with an answer key or a human tester</strong>
      {!cmp && !open && (
        <div className="muted small">
          Paste the answer key of a known-bug test site, or the bug list a human tester wrote for the same site, to see what the tool found, what it missed and its false alarms.{" "}
          <button className="btn small ghost" onClick={edit}>
            Paste a list
          </button>
        </div>
      )}
      {open && (
        <div className="human-form">
          <div className="row" role="radiogroup" aria-label="What the list is">
            <label>
              <input type="radio" name={`kind-${runId}`} checked={kind === "key"} onChange={() => setKind("key")} /> The answer key of a known-bug test site
            </label>
            <label>
              <input type="radio" name={`kind-${runId}`} checked={kind === "human"} onChange={() => setKind("human")} /> A human tester's bug list
            </label>
          </div>
          <label>
            {kind === "key" ? "Name of the test site or key" : "Tester's name"}
            <input value={tester} onChange={(e) => setTester(e.target.value)} placeholder={kind === "key" ? "Answer key" : "Human tester"} maxLength={80} />
          </label>
          <label>
            One bug per line (add the page address when you have it).{" "}
            {kind === "key" ? 'Start a line with "Not a bug:" for a case the tool must not report: a match counts as a false alarm.' : ""}
            <textarea
              rows={8}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={
                kind === "key"
                  ? "Image has no alt text /images\nContact form accepts a wrong email /contact\nNot a bug: the hidden honeypot field /contact\nNot a bug: privacy notice is long but has a summary /privacy"
                  : "Image has no alt text /images\nContact form fields have no name /form\nCountdown starts again on every visit https://example.com/offer"
              }
            />
          </label>
          {error && <div className="error small">{error}</div>}
          <div className="row">
            <button className="btn small" disabled={busy || !text.trim()} onClick={() => save(text)}>
              {busy ? "Comparing…" : "Compare"}
            </button>
            <button className="btn small ghost" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {cmp && !open && (
        <>
          <div className="human-counts">
            <span>
              <b>{cmp.counts.both}</b> {key ? "found" : "found by both"}
            </span>
            <span className="bad">
              <b>{cmp.counts.onlyHuman}</b> {key ? "missed" : `only ${cmp.tester} found (the tool missed)`}
            </span>
            {(key || alarms.length > 0) && (
              <span className="bad">
                <b>{alarms.length}</b> false {alarms.length === 1 ? "alarm" : "alarms"}
              </span>
            )}
            <span>
              <b>{cmp.counts.onlyTool}</b> {key ? "not on the answer key" : "only the tool found"}
            </span>
          </div>
          <div className="muted small">
            {key
              ? `${cmp.tester !== "Answer key" ? `${cmp.tester}: ` : ""}the answer key lists ${plural(cmp.counts.human, "bug")}${cmp.counts.good ? ` and ${plural(cmp.counts.good, "known-good case")}` : ""}, the tool reported ${cmp.counts.tool}. `
              : `${cmp.tester} listed ${plural(cmp.counts.human, "bug")}, the tool ${cmp.counts.tool}. `}
            Matched by meaning on the same page, not by exact words: check the pairs.
            {cmp.by ? ` Pasted by ${cmp.by} on ${new Date(cmp.at).toLocaleDateString("en-IN", { dateStyle: "medium" })}.` : ""}{" "}
            <button className="btn small ghost" onClick={edit}>
              Change the list
            </button>{" "}
            <button className="btn small ghost" onClick={() => save("")} disabled={busy}>
              Remove
            </button>
          </div>
          {cmp.onlyHuman.length > 0 && (
            <>
              <div className="human-head">{key ? "Missed: on the answer key, not reported by the tool" : `Only ${who} found (the tool missed)`}</div>
              <ul>
                {cmp.onlyHuman.map((h, i) => (
                  <li key={i}>
                    {h.text} {h.page && <span className="muted small">{h.page}</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {alarms.length > 0 && (
            <>
              <div className="human-head">False alarms: the tool reported a case the list says is not a bug</div>
              <ul>
                {alarms.map((x, i) => (
                  <li key={i}>
                    <span className={`sev-badge ${x.bug.severity}`}>{SEV[x.bug.severity as Bug["severity"]] ?? x.bug.severity}</span> {x.bug.title} <span className="muted small">{x.bug.id}</span>
                    <div className="muted small">
                      Not a bug: {x.human.text} {x.human.page}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {cmp.both.length > 0 && (
            <>
              <div className="human-head">{key ? "Found" : "Found by both"}</div>
              <ul>
                {cmp.both.map((x, i) => (
                  <li key={i}>
                    {x.human.text} {x.human.page && <span className="muted small">{x.human.page}</span>}
                    <div className="muted small">
                      Tool: <span className={`sev-badge ${x.bug.severity}`}>{SEV[x.bug.severity as Bug["severity"]] ?? x.bug.severity}</span> {x.bug.title} ({x.bug.id})
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {key && releases.length > 1 && (
            <>
              <div className="human-head">Each test of this project against the answer key</div>
              <div className="table-wrap">
                <table className="small">
                  <thead>
                    <tr>
                      <th>Test</th>
                      <th>Found</th>
                      <th>Missed</th>
                      <th>False alarms</th>
                      <th>Not on the key</th>
                    </tr>
                  </thead>
                  <tbody>
                    {releases.map((r) => (
                      <tr key={r.runId} className={r.runId === runId ? "current" : undefined}>
                        <td>
                          {new Date(r.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                          {r.version ? <span className="muted small"> checks v{r.version}</span> : null}
                        </td>
                        <td>
                          {r.found} of {r.total}
                        </td>
                        <td>{r.missed}</td>
                        <td>{r.falseAlarms}</td>
                        <td>{r.notOnKey}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="muted small">Counted on the tool's own list, before anyone marked a false alarm, so a release that gets worse shows up here.</div>
            </>
          )}
          {cmp.onlyTool.length > 0 && (
            <>
              <div className="human-head">{key ? "Not on the answer key: a real extra find, or a false alarm to check" : "Only the tool found"}</div>
              <ul>
                {cmp.onlyTool.slice(0, 40).map((b) => (
                  <li key={b.id}>
                    <span className={`sev-badge ${b.severity}`}>{SEV[b.severity as Bug["severity"]] ?? b.severity}</span> {b.title} <span className="muted small">{b.id}</span>
                  </li>
                ))}
                {cmp.onlyTool.length > 40 && <li className="muted">and {cmp.onlyTool.length - 40} more</li>}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
