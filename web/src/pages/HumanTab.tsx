import { useEffect, useState } from "react";
import type { CaseResult, TesterReport } from "../../../src/tester/types.ts";
import { api } from "../api.ts";
import { plural } from "../lib.ts";
import { Sev } from "../ui.tsx";

/**
 * "Tested like a human": the AI tester's cases, each with why it was run, what should have
 * happened and what did, every step with its screenshot, and the files the site gave back
 * (with what was found inside them).
 */
export function HumanTab({ runId }: { runId: string }) {
  const [report, setReport] = useState<TesterReport | null>(null);
  const [error, setError] = useState("");
  const [show, setShow] = useState<"all" | "failed">("all");
  useEffect(() => {
    fetch(api.artifact(runId, "tool-ai-tester.json"))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("The AI tester's results are not available for this test."))))
      .then((j: TesterReport) => setReport(j))
      .catch((e: Error) => setError(e.message));
  }, [runId]);
  if (error) return <div className="card muted">{error}</div>;
  if (!report) return <div className="loading">Loading…</div>;
  const n = (s: CaseResult["status"]) => report.cases.filter((c) => c.status === s).length;
  const cases = report.cases.filter((c) => show === "all" || c.status === "failed");
  return (
    <section className="human-tab">
      <div className="card human-head">
        <div>
          <div className="eyebrow">What the site does</div>
          <p className="human-purpose">{report.site.purpose}</p>
          <div className="muted small">
            Explored {plural(report.site.pages.length, "page")} · brain: {report.brain} ·{" "}
            {report.safeMode ? "safe mode (no orders, payments, deletes or real enquiries)" : "forms were sent (test or own site)"}
          </div>
        </div>
        <div className="human-counts">
          <span className="hc bad">{n("failed")} failed</span>
          <span className="hc ok">{n("passed")} passed</span>
          <span className="hc muted">{n("blocked")} could not test or need a manual check</span>
          <span className="hc muted">{n("skipped")} skipped</span>
        </div>
      </div>
      {report.changes && (
        <div className="diff-banner">
          <span className="diff-label">Since the last AI test</span>
          <span className="diff-new">{report.changes.newFailures.length} new failures</span>
          <span className="diff-fixed">{report.changes.nowPassing.length} now passing</span>
          <span className="diff-reopened">{report.changes.stillFailing.length} still failing</span>
        </div>
      )}
      {report.notes.map((x, i) => (
        <p key={i} className="muted small">
          {x}
        </p>
      ))}
      <div className="pills">
        <button className={`pill ${show === "all" ? "active" : ""}`} onClick={() => setShow("all")}>
          All {report.cases.length} cases
        </button>
        <button className={`pill ${show === "failed" ? "active" : ""}`} onClick={() => setShow("failed")}>
          Failed only
        </button>
        <a className="btn ghost small" href={api.artifact(runId, "tool-ai-tester.html")} target="_blank" rel="noreferrer">
          Open the full AI tester report ↗
        </a>
      </div>
      <div className="human-cases">
        {cases.map((c) => (
          <CaseCard key={c.id} c={c} runId={runId} />
        ))}
        {cases.length === 0 && <div className="card good-card">No failed cases.</div>}
      </div>
      {report.reviews.length > 0 && (
        <>
          <h2 className="section-title">First-time visitor review</h2>
          <div className="human-reviews">
            {report.reviews.map((v, i) => (
              <div className="card review-card" key={v.url}>
                <div className="review-shots">
                  <img src={api.artifact(runId, `tool-ai-tester-review-${i + 1}-desktop.jpg`)} alt="Desktop view" loading="lazy" />
                  <img className="phone" src={api.artifact(runId, `tool-ai-tester-review-${i + 1}-phone.jpg`)} alt="Phone view" loading="lazy" />
                </div>
                <div>
                  <a href={v.url} target="_blank" rel="noreferrer">
                    <strong>{v.url}</strong>
                  </a>
                  <span className="muted small"> · {v.by === "ai" ? "AI reviewer" : "GLV rules"}</span>
                  <p>“{v.firstImpression}”</p>
                  <div className="review-checks">
                    <Check label="Purpose clear in 5 seconds" v={v.purposeClear} />
                    <Check label="Main button obvious" v={v.ctaObvious} />
                    <Check label="Menu clear" v={v.navClear} />
                    <Check label="Contact details" v={v.trust.contact} />
                    <Check label="About page" v={v.trust.about} />
                    <Check label="Reviews" v={v.trust.reviews} />
                    <Check label="Policies" v={v.trust.policies} />
                  </div>
                  {v.issues.length > 0 && (
                    <ul className="review-issues">
                      {v.issues.map((x) => (
                        <li key={x.title}>
                          <strong>{x.title}</strong>: {x.why} <span className="muted">Fix: {x.fix}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function Check({ label, v }: { label: string; v: boolean | null }) {
  return <span className={`review-check ${v === null ? "muted" : v ? "ok" : "bad"}`}>{v === null ? "?" : v ? "✓" : "✗"} {label}</span>;
}

function CaseCard({ c, runId }: { c: CaseResult; runId: string }) {
  const [open, setOpen] = useState(c.status === "failed");
  const [big, setBig] = useState<string | null>(null);
  // Round 8 (Lucky): the same words as the bug list.
  // Round 12 (Lucky: "a tool crash shows 'failed' on its picture"): our own program error says so, on the card and its steps.
  const toolError = c.actual.startsWith("Could not test (tool error)");
  const label = toolError ? "Could not test (tool error)" : c.status === "passed" ? "Passed" : c.status === "failed" ? "Failed" : c.status === "blocked" ? (/^Needs manual check/i.test(c.actual) ? "Needs manual check" : "Could not test") : "Skipped";
  return (
    <div className={`card case-card case-${c.status}`}>
      <button className="case-head" onClick={() => setOpen(!open)}>
        <span className={`case-badge case-badge-${c.status}`}>{label}</span>
        <span className="case-title">{c.title}</span>
        <span className="muted small">
          {c.by === "ai" ? "AI case" : "built-in flow"}
          {c.status === "failed" && (
            <>
              {" "}
              · <Sev s={c.severity} /> · {c.confidence} confidence ({c.failures}/{c.tries})
            </>
          )}
        </span>
      </button>
      {open && (
        <div className="case-body">
          <p className="muted small">{c.why}</p>
          <div className="exp-act">
            <div>
              <div className="stat-label">Expected</div>
              <div>{c.expected}</div>
            </div>
            <div>
              <div className="stat-label">Actual</div>
              <div className={c.status === "failed" ? "bad" : ""}>{c.actual}</div>
            </div>
          </div>
          {c.steps.length > 0 && (
            <ol className="case-steps">
              {c.steps.map((s) => (
                <li key={s.n} className={s.ok || toolError ? "" : "bad"}>
                  <div>
                    {s.text}
                    {s.error && (toolError && !s.ok ? <div className="small muted">Could not test (tool error): GLV's test stopped here with a program error. Not a bug of the site.</div> : <div className="small bad">{s.error}</div>)}
                    {s.thought && <div className="small muted">Thinking: {s.thought}</div>}
                  </div>
                  {s.screenshot && (
                    <button className="case-thumb" onClick={() => setBig(big === s.screenshot ? null : (s.screenshot as string))} title="Show bigger">
                      <img src={api.artifact(runId, s.screenshot)} alt={`After step ${s.n}`} loading="lazy" />
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )}
          {big && <img className="big-shot" src={api.artifact(runId, big)} alt="Picture after the step" />}
          {c.outputs.map((o) => (
            <div className="case-output" key={o.file}>
              <div>
                <strong>Output file:</strong>{" "}
                <a href={api.artifact(runId, o.file)} download>
                  {o.name}
                </a>{" "}
                <span className="muted small">
                  {o.type.toUpperCase()}
                  {o.pages ? ` · ${plural(o.pages, "page")}` : ""}
                  {o.pageSizes ? ` · ${o.pageSizes.join(", ")}` : ""}
                </span>
              </div>
              <ul className="output-checks">
                {o.checks.map((k, i) => (
                  <li key={i} className={k.ok ? "ok" : "bad"}>
                    {k.ok ? "✓" : "✗"} {k.text}
                  </li>
                ))}
              </ul>
              {o.previews && o.previews.length > 0 && (
                <div className="output-previews">
                  {o.previews.map((p, i) => (
                    <img key={p} src={api.artifact(runId, p)} alt={`Output page ${i + 1}`} loading="lazy" />
                  ))}
                </div>
              )}
            </div>
          ))}
          {(c.status === "failed" || c.status === "blocked") && (
            <div className="small">
              <b>What the page said:</b> {c.messages && c.messages.length ? c.messages.slice(0, 3).map((m) => `"${m}"`).join(" | ") : "nothing (no message, alert or error text showed)"}
              <br />
              <b>Browser console:</b> {c.consoleErrors.length ? `${c.consoleErrors.length} error(s)` : "no errors"} · <b>Network:</b>{" "}
              {c.failedRequests.length ? `${c.failedRequests.length} call(s) failed` : "no failed calls"}
            </div>
          )}
          {c.consoleErrors.length > 0 && <div className="small bad">Browser errors: {c.consoleErrors.slice(0, 4).join(" | ")}</div>}
          {c.failedRequests.length > 0 && <div className="small bad">Failed calls: {c.failedRequests.slice(0, 4).join(" | ")}</div>}
          {c.tracking && c.tracking.length > 0 && <div className="small muted">Tracking seen: {c.tracking.join(", ")}</div>}
          {c.note && <div className="small muted">{c.note}</div>}
          <div className="small">
            <a href={c.url} target="_blank" rel="noreferrer">
              Open the page ↗
            </a>
            {c.har && (
              <>
                {" · "}
                <a href={api.artifact(runId, c.har)} download>
                  Network log (HAR)
                </a>
              </>
            )}
            {c.tree && (
              <>
                {" · "}
                <a href={api.artifact(runId, c.tree)} target="_blank" rel="noreferrer">
                  Accessibility tree
                </a>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
