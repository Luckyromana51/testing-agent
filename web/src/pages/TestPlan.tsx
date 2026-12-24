import { useEffect, useRef, useState } from "react";
import { api, type ProjectSummary, type RequirementTest, type TestPlanView } from "../api.ts";
import { timeAgo } from "../lib.ts";

/*
 * Round 9 (Lucky: "a visible test plan (purpose, users, main journeys, risks) that the owner can
 * edit, and requirements input that turns requirements into tests with expected results").
 */

type Fields = { purpose: string; users: string; journeys: string; risks: string; requirements: string };
const FIELDS = (v: TestPlanView): Fields => ({ purpose: v.plan.purpose, users: v.plan.users, journeys: v.plan.journeys, risks: v.plan.risks, requirements: v.plan.requirements });

export function TestPlanTab({ project }: { project: ProjectSummary }) {
  const [view, setView] = useState<TestPlanView | null>(null);
  const [f, setF] = useState<Fields | null>(null);
  const [preview, setPreview] = useState<RequirementTest[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const load = (v: TestPlanView) => {
    setView(v);
    setF(FIELDS(v));
    setPreview(v.preview);
  };
  useEffect(() => {
    api.testPlan(project.id).then(load, (e: Error) => setError(e.message));
  }, [project.id]);

  // The requirements as tests, shown as you type (after a short pause).
  useEffect(() => {
    if (!f) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api.previewRequirements(f.requirements).then(setPreview, () => {});
    }, 500);
    return () => window.clearTimeout(timer.current);
  }, [f?.requirements]);

  if (error && !view) return <div className="error">{error}</div>;
  if (!view || !f) return <div className="loading">Loading…</div>;
  const changed = JSON.stringify(f) !== JSON.stringify(FIELDS(view));
  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const act = async (fn: () => Promise<TestPlanView>, after?: string) => {
    setBusy(true);
    setError("");
    try {
      load(await fn());
      if (after) {
        setSaved(true);
        setTimeout(() => setSaved(false), 2500);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h2 className="section-title">Test plan</h2>
      <div className="card">
        <div className="note small">
          {view.saved ? (
            <>
              <b>Your plan.</b> Saved {view.plan.updatedAt ? timeAgo(view.plan.updatedAt) : ""}
              {view.plan.by ? ` by ${view.plan.by}` : ""}. Every test uses it: the journeys and risks become the AI tester&apos;s goals, and
              each requirement becomes a task with its expected result.
            </>
          ) : (
            <>
              <b>A draft.</b> The tool wrote it from the product type and what the last test found. Change anything, then press Save:
              tests use the plan only after you save it.
            </>
          )}
        </div>
        <label className="form-field">
          <span>What the product is for (one line)</span>
          <input className="input" value={f.purpose} maxLength={500} onChange={set("purpose")} />
        </label>
        <div className="plan-grid">
          <label className="form-field">
            <span>Who uses it (one per line)</span>
            <textarea className="input" rows={5} value={f.users} onChange={set("users")} />
          </label>
          <label className="form-field">
            <span>Main journeys (one per line)</span>
            <textarea className="input" rows={5} value={f.journeys} onChange={set("journeys")} />
          </label>
        </div>
        <label className="form-field">
          <span>Risks: what would hurt most if it broke (one per line)</span>
          <textarea className="input" rows={4} value={f.risks} onChange={set("risks")} />
        </label>
        <label className="form-field">
          <span>Requirements (one per line). Put the exact words a page must show in quotes.</span>
          <textarea
            className="input"
            rows={5}
            value={f.requirements}
            onChange={set("requirements")}
            placeholder={'The home page shows "Book a free consultation"\nThe contact form asks for a name, an email and a message\nStaff cannot open /admin\nForgot password sends a reset email'}
          />
        </label>
        <div className="row">
          <button className="btn primary" disabled={busy || (!changed && view.saved)} onClick={() => act(() => api.saveTestPlan(project.id, f), "saved")}>
            {busy ? "Saving…" : view.saved ? "Save changes" : "Save the plan"}
          </button>
          <button className="btn" disabled={busy} title="A new draft from the last test (not saved until you press Save)" onClick={() => act(() => api.draftTestPlan(project.id))}>
            Draft again from the last test
          </button>
          {view.saved && (
            <button className="btn ghost" disabled={busy} title="Remove your plan: tests go back to the tool's own goals" onClick={() => act(() => api.resetTestPlan(project.id))}>
              Remove the plan
            </button>
          )}
          {saved && <span className="ok small">Saved. The next test uses it.</span>}
        </div>
        {error && <div className="error">{error}</div>}
      </div>

      <h2 className="section-title">The requirements as tests</h2>
      <div className="card table-card">
        {preview.length ? (
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>Requirement</th>
                <th>Expected result</th>
                <th>How it is checked</th>
              </tr>
            </thead>
            <tbody>
              {preview.map((r) => (
                <tr key={r.n}>
                  <td className="muted">{r.n}</td>
                  <td>{r.requirement}</td>
                  <td>{r.expected}</td>
                  <td className={r.manual ? "warn small" : "small"}>{r.how}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="muted small pad">Write requirements above, one per line, to see the tests they become.</div>
        )}
      </div>

      {view.goals.length > 0 && (
        <>
          <h2 className="section-title">Goals the AI tester gets from this plan</h2>
          <div className="card">
            <ol className="small plan-goals">
              {view.goals.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ol>
            <div className="muted small">Goals typed in the AI tester&apos;s own settings (What runs tab) take their place.</div>
          </div>
        </>
      )}
    </>
  );
}
