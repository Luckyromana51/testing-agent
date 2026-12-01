import { useEffect, useState } from "react";
import type { Bug } from "../../../src/bugs.ts";
import { api, type BugsInfo } from "../api.ts";
import { plural } from "../lib.ts";

/**
 * The bug list a client opens: each bug once, in one simple format (where, steps, expected and
 * actual, picture, how to fix), with New / Came back / Fixed against the last test, a "Mark as
 * false alarm" button, and the CSV or JSON to import into Jira or Linear.
 */
const SEV = { critical: "Critical", high: "High", medium: "Medium", low: "Low" } as const;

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
            {data.since ? (
              <span className="muted">
                {" "}
                Since the last test of this site: {data.since.new} new, {data.since.still} still open, {data.since.cameBack} came back, {data.since.fixed} fixed.
              </span>
            ) : data.diff ? (
              <span className="muted">
                {" "}
                Since the last test: {data.diff.new} new, {data.diff.fixed} fixed, {data.diff.reopened} came back.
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

      {data.fixed.length > 0 && (
        <div className="card fixed-box">
          <strong>Fixed since the last test ({data.fixed.length})</strong>
          <ul>
            {data.fixed.slice(0, 30).map((f) => (
              <li key={f.ref}>
                <span className="change-tag fixed">Fixed</span> {f.title} <span className="muted small">{f.ref}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card small-box">
        <strong>What was not tested</strong>
        <div className="muted small">
          {o.counts.passed} checks passed · {o.counts.failed} found bugs · {o.counts["could-not-test"]} could not test · {o.counts["not-applicable"]} not applicable to this site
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
        {o.notApplicable.length > 0 && (
          <div className="muted small">
            Not applicable: {o.notApplicable.slice(0, 15).map((x) => x.name).join(", ")}
            {o.notApplicable.length > 15 ? ` and ${o.notApplicable.length - 15} more` : ""}.
          </div>
        )}
      </div>

      {data.falseAlarms.length > 0 && (
        <details className="card">
          <summary>
            {plural(data.falseAlarms.length, "bug")} marked as a false alarm (left out of the report)
          </summary>
          <ul>
            {data.falseAlarms.map((f) => (
              <li key={f.key}>
                {f.title}{" "}
                <button className="btn small ghost" onClick={() => api.falseAlarm(runId, f.key, "", true).then(load).catch((e: Error) => setError(e.message))}>
                  Put back
                </button>
              </li>
            ))}
          </ul>
        </details>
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
        {b.change === "new" && <span className="change-tag new">New</span>}
        {b.change === "came-back" && <span className="change-tag back">Came back</span>}
        {b.quickWin && <span className="change-tag quick">Quick win</span>}
        <span className="muted small">
          {plural(b.pages.length, "page")}
          {b.ref ? ` · ${b.ref}` : ""}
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
          {b.expected ? (
            <div className="exp-act">
              <div>
                <div className="stat-label">Expected</div>
                <div>{b.expected}</div>
              </div>
              <div>
                <div className="stat-label">Actual</div>
                <div className="bad">{b.actual}</div>
              </div>
            </div>
          ) : (
            <div>
              <div className="stat-label">What the test found</div>
              <div className="bad">{b.actual}</div>
            </div>
          )}
          {b.found && b.found !== b.actual && <pre className="bug-found">{b.found}</pre>}
          {b.template && <div className="muted small">One fix for all pages: the same element is on {b.pages.length} pages (it is part of the site template).</div>}
          {b.screenshot && (
            <figure className="bug-figure">
              <img className="bug-shot" src={api.artifact(runId, b.screenshot)} alt={b.screenshotKind === "bug" ? "Picture of the bug" : "The page where it was found"} loading="lazy" />
              <figcaption className="muted small">{b.screenshotKind === "bug" ? "Picture of the bug" : "The page where it was found"}</figcaption>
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
              <div className="muted small">It leaves the bug list, the PDF and the CSV, in this test and the next ones.</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
