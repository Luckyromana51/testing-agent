import { useState } from "react";
import type { AgentInfo } from "../../../src/agents/types.ts";
import type { ToolChoice } from "../../../src/tools/types.ts";
import type { ProductType } from "../../../src/types.ts";
import { offByDefaultWhy, onByDefault } from "../../../src/tools/defaults.ts";
import { api, type Meta, type MetaTool, type PermissionView } from "../api.ts";
import { CATEGORY_LABEL } from "../lib.ts";
import { Toggle } from "../ui.tsx";

/** Checks the tester turned off for this test: agent id → false. Empty means every check runs. */
export type AgentDraft = Record<string, boolean>;

/**
 * Every check (test case) of the product with its own on/off switch, grouped by kind, with a
 * switch for each whole group. Everything starts on.
 */
export function AgentToggles({ agents, off, onChange }: { agents: AgentInfo[]; off: AgentDraft; onChange: (d: AgentDraft) => void }) {
  const [find, setFind] = useState("");
  const isOn = (id: string) => off[id] !== false;
  const set = (ids: string[], on: boolean) => {
    const next = { ...off };
    for (const id of ids) {
      if (on) delete next[id];
      else next[id] = false;
    }
    onChange(next);
  };
  const shown = agents.filter((a) => !find || `${a.name} ${a.description}`.toLowerCase().includes(find.toLowerCase()));
  const groups = [...new Set(shown.map((a) => a.category))];
  const onCount = agents.filter((a) => isOn(a.id)).length;
  return (
    <div className="agent-toggles">
      <div className="agent-toggles-head">
        <span className="small">
          <strong>{onCount}</strong> of {agents.length} checks on
        </span>
        <input className="input small-input" placeholder="Find a check" aria-label="Find a check" value={find} onChange={(e) => setFind(e.target.value)} />
        <button type="button" className="btn ghost small" onClick={() => set(agents.map((a) => a.id), true)}>
          All on
        </button>
        <button type="button" className="btn ghost small" onClick={() => set(agents.map((a) => a.id), false)}>
          All off
        </button>
      </div>
      {groups.map((cat) => {
        const list = shown.filter((a) => a.category === cat);
        const allOn = list.every((a) => isOn(a.id));
        return (
          <fieldset className="agent-group" key={cat}>
            <legend>
              <Toggle on={allOn} onChange={(v) => set(list.map((a) => a.id), v)} label={`All ${CATEGORY_LABEL[cat]} checks`} />
              <span className={`cat-dot cat-${cat}`} /> {CATEGORY_LABEL[cat]}
              <span className="muted small"> {list.filter((a) => isOn(a.id)).length}/{list.length}</span>
            </legend>
            <div className="agent-rows">
              {list.map((a) => (
                <label className={`agent-row ${isOn(a.id) ? "" : "off"}`} key={a.id} title={a.description}>
                  <Toggle on={isOn(a.id)} onChange={(v) => set([a.id], v)} label={a.name} />
                  <span className="agent-row-text">
                    <span className="agent-row-name">{a.name}</span>
                    <span className="muted small">{a.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
      {shown.length === 0 && <div className="muted small">No check matches "{find}".</div>}
    </div>
  );
}

const WEB_PRODUCTS: ProductType[] = ["website", "ecommerce", "webapp", "saas", "crm"];

/** Which tools are on, and their options, while the tester is choosing. */
export type ToolDraft = Record<string, { on: boolean; options: Record<string, string> }>;

export function toolsForType(meta: Meta, type: ProductType): MetaTool[] {
  return meta.tools.filter((t) => t.products.includes(type));
}

/** A check that reads a client system and runs by itself when the project has that connection: the Connections tab switches it, not a box here. */
export const byConnection = (t: MetaTool) => Boolean(t.needsConnection && !t.manual);

/**
 * The starting choice: a project's saved tools, or else the tools that fit this kind of project
 * and are installed here (the same rule the server uses, src/tools/defaults.ts). Checks that read
 * a client system are never in the list: the server adds them when the project has the connection.
 */
export function toolDraft(meta: Meta, type: ProductType, saved?: ToolChoice[]): ToolDraft {
  const draft: ToolDraft = {};
  for (const t of toolsForType(meta, type)) {
    const s = saved?.find((c) => c.id === t.id);
    draft[t.id] = {
      // Tools on the Mac helper take over a Mac's screen (VoiceOver speaks): only when chosen.
      on: byConnection(t) ? false : saved ? Boolean(s) : onByDefault(t, type, { ready: t.ready }),
      options: Object.fromEntries(
        (t.options ?? []).flatMap((o) => [
          [o.id, s?.options?.[o.id] ?? o.default],
          ...(o.kind === "file" && s?.options?.[`${o.id}:name`] ? [[`${o.id}:name`, s.options[`${o.id}:name`]]] : []),
        ]),
      ),
    };
  }
  return draft;
}

export function toolChoices(meta: Meta, draft: ToolDraft): ToolChoice[] {
  return Object.entries(draft)
    .filter(([, d]) => d.on)
    .map(([id, d]) => {
      const tool = meta.tools.find((t) => t.id === id);
      const options = Object.fromEntries(Object.entries(d.options).filter(([k, v]) => tool?.options?.find((o) => o.id === k)?.default !== v));
      return { id, ...(Object.keys(options).length ? { options } : {}) };
    });
}

/**
 * One tab for the platform's own checks, then one tab per outside tool that fits the product
 * type: what it checks, whether it is safe, its options, and a switch to run it.
 */
/** The client's permission a load or attack tool can use: not withdrawn and not over (the server checks the proof again before each test). */
export function usablePermission(permissions: PermissionView[] | undefined, tool: MetaTool): PermissionView | undefined {
  if (tool.safety !== "permission") return undefined;
  const now = Date.now();
  return (permissions ?? [])
    .filter((p) => p.kinds.includes(tool.permission ?? "attack") && !p.revokedAt && Date.parse(p.until) >= now)
    .sort((a, b) => b.maxUsers - a.maxUsers)[0];
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

export function ToolTabs({
  meta,
  type,
  agents,
  draft,
  onChange,
  permissions,
  projectId,
  agentOff,
  onAgentsChange,
}: {
  meta: Meta;
  type: ProductType;
  agents: AgentInfo[];
  draft: ToolDraft;
  onChange: (d: ToolDraft) => void;
  /** The project's permissions for load and attack tests; undefined before the project exists. */
  permissions?: PermissionView[];
  /** The project, for the link to its Load and attack tab. */
  projectId?: string;
  /** With these, each check gets its own on/off switch (new tests). */
  agentOff?: AgentDraft;
  onAgentsChange?: (d: AgentDraft) => void;
}) {
  const tools = toolsForType(meta, type);
  const [active, setActive] = useState("glv");
  const tool = tools.find((t) => t.id === active);
  const set = (id: string, patch: Partial<ToolDraft[string]>) => onChange({ ...draft, [id]: { ...draft[id], ...patch } });
  const [uploading, setUploading] = useState<string>();
  const [uploadError, setUploadError] = useState<string>();
  const missingFile = tool ? (tool.options ?? []).some((o) => o.required && !draft[tool.id]?.options[o.id]) : false;
  const permit = tool ? usablePermission(permissions, tool) : undefined;
  const needsPermit = tool?.safety === "permission" && !permit;
  const overLimit = (o: { id: string }, value: string) =>
    Boolean(permit && tool && ((tool.limits?.users === o.id && Number(value) > permit.maxUsers) || (tool.limits?.minutes === o.id && Number(value) > permit.maxMinutes)));
  const loginNote = (t: MetaTool) =>
    t.needsDevice
      ? "Runs on a test phone from Owner panel > Test phones. With a saved app login, it signs in and tests the screens behind it too."
      : t.needsMac
      ? `Runs on GLV's Mac helper: the Mac opens ${type === "ios" ? "the app" : "the pages"} and sends back what it saw.${WEB_PRODUCTS.includes(type) ? " It tests what anyone can reach, without the saved login." : ""}`
      : WEB_PRODUCTS.includes(type)
      ? t.signedIn === "uses-login"
        ? "With a saved login, it tests the signed-in pages too, using the same session."
        : "Tests what anyone on the internet can reach; it does not use the saved login."
      : type === "api"
        ? t.signedIn === "uses-login"
          ? "Uses the project's saved API login."
          : "Does not use the saved login."
        : t.signedIn === "uses-login"
          ? "Reads the code on this server; uses the saved Git token only to download more history."
          : "Reads the code on this server; nothing is sent to the client's systems.";

  return (
    <div className="tool-tabs-wrap">
      <div className="tool-tabs" role="tablist" aria-label="Tests to run">
        <button type="button" role="tab" aria-selected={active === "glv"} className={active === "glv" ? "active" : ""} onClick={() => setActive("glv")}>
          <span className="tool-dot on" />
          GLV checks <span className="tab-count">{agentOff ? agents.filter((a) => agentOff[a.id] !== false).length : agents.length}</span>
        </button>
        {tools.map((t) => (
          <button
            type="button"
            role="tab"
            key={t.id}
            aria-selected={active === t.id}
            className={active === t.id ? "active" : ""}
            onClick={() => setActive(t.id)}
            title={draft[t.id]?.on ? `${t.name} is on` : byConnection(t) ? `${t.name} runs when the project has the connection` : `${t.name} is off`}
          >
            <span className={`tool-dot ${draft[t.id]?.on ? "on" : !t.ready ? "missing" : byConnection(t) || (t.safety === "permission" && !usablePermission(permissions, t)) ? "optional" : "off"}`} />
            {t.name}
          </button>
        ))}
      </div>

      <div className="tool-panel" role="tabpanel">
        {!tool ? (
          <>
            <div className="tool-head">
              <div className="grow">
                <div className="tool-name">GLV checks</div>
                <div className="muted small">
                  {agentOff ? "The platform's own checks. Each one can be switched off for this project." : "The platform's own specialist agents · always on"}
                </div>
              </div>
              <span className="safety safe">Safe</span>
            </div>
            {agentOff && onAgentsChange ? (
              <AgentToggles agents={agents} off={agentOff} onChange={onAgentsChange} />
            ) : (
            <div className="agent-chips">
              {agents.map((a) => (
                <div className="agent-chip" key={a.id} title={a.description}>
                  <span className={`cat-dot cat-${a.category}`} />
                  {a.name}
                  <span className="muted"> · {CATEGORY_LABEL[a.category]}</span>
                </div>
              ))}
            </div>
            )}
            {tools.length > 0 && <p className="muted small">The other tabs add outside tools to the same test. Their findings join this report and the Issues board.</p>}
          </>
        ) : (
          <>
            <div className="tool-head">
              <div className="grow">
                <div className="tool-name">{tool.name}</div>
                <div className="muted small">
                  {tool.maker} · {tool.licence} · {tool.takes}
                </div>
              </div>
              {tool.needsMac && <span className="safety mac">Mac helper</span>}
              {tool.needsDevice && <span className="safety mac">Test phone</span>}
              <span className={`safety ${tool.safety === "safe" ? "safe" : permit ? "allowed" : "optional"}`}>
                {tool.safety === "safe" ? "Safe: no attacks" : permit ? (permit.own ? "Unlocked: own system" : "Unlocked: client's permission") : "Optional · locked"}
              </span>
            </div>
            <p className="tool-desc">{tool.description}</p>
            <ul className="tool-checks">
              {tool.checks.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <div className="muted small">
              {loginNote(tool)} Findings count towards {CATEGORY_LABEL[tool.category]} only when the check applies; when it does not fit the site it says "Not applicable" and counts for nothing.
            </div>
            {offByDefaultWhy(tool, type) && <div className="tool-hint">{offByDefaultWhy(tool, type)}</div>}
            {(tool.options ?? []).length > 0 && (
              <div className="form-row tool-options">
                {tool.options!.map((o) =>
                  o.kind === "file" ? (
                    <div className="form-field tool-file" key={o.id}>
                      <span>{o.label}</span>
                      <label className={`btn ${draft[tool.id]?.options[o.id] ? "" : "primary"} small`}>
                        {uploading === o.id ? "Uploading…" : draft[tool.id]?.options[o.id] ? "Replace file" : `Upload ${o.accept ?? ""} file`}
                        <input
                          type="file"
                          accept={o.accept}
                          hidden
                          disabled={!tool.ready || needsPermit || uploading === o.id}
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            if (!file) return;
                            setUploading(o.id);
                            setUploadError(undefined);
                            try {
                              const up = await api.upload(file);
                              set(tool.id, { on: true, options: { ...draft[tool.id].options, [o.id]: up.file, [`${o.id}:name`]: up.fileName } });
                            } catch (err) {
                              setUploadError((err as Error).message);
                            } finally {
                              setUploading(undefined);
                            }
                          }}
                        />
                      </label>
                      <span className="small">
                        {draft[tool.id]?.options[o.id] ? (
                          <>
                            Using <strong>{draft[tool.id].options[`${o.id}:name`] ?? "the uploaded file"}</strong>
                          </>
                        ) : (
                          "Nothing uploaded yet."
                        )}
                      </span>
                      {o.hint && <span className="muted small">{o.hint}</span>}
                      {uploadError && <span className="error-text small">{uploadError}</span>}
                    </div>
                  ) : o.kind === "text" ? (
                    <label className="form-field tool-text" key={o.id}>
                      <span>
                        {o.label}
                        {o.required ? " *" : ""}
                      </span>
                      {o.multiline ? (
                        <textarea
                          className="input tool-textarea"
                          rows={4}
                          value={draft[tool.id]?.options[o.id] ?? o.default}
                          placeholder={o.placeholder}
                          maxLength={o.maxLength ?? 500}
                          disabled={!tool.ready}
                          onChange={(e) => set(tool.id, { options: { ...draft[tool.id].options, [o.id]: e.target.value } })}
                        />
                      ) : (
                        <input
                          className="input"
                          value={draft[tool.id]?.options[o.id] ?? o.default}
                          placeholder={o.placeholder}
                          maxLength={o.maxLength ?? 500}
                          disabled={!tool.ready}
                          onChange={(e) => set(tool.id, { options: { ...draft[tool.id].options, [o.id]: e.target.value } })}
                        />
                      )}
                      {o.hint && <span className="muted small">{o.hint}</span>}
                    </label>
                  ) : o.kind === "toggles" ? (
                    <div className="form-field tool-toggles" key={o.id}>
                      <span>{o.label}</span>
                      <div className="toggle-grid">
                        {o.choices.map((c) => {
                          const on = (draft[tool.id]?.options[o.id] ?? o.default).split(",").map((s) => s.trim()).filter(Boolean);
                          const checked = on.includes(c.value);
                          return (
                            <label className="check" key={c.value}>
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={!tool.ready}
                                onChange={(e) => {
                                  const next = new Set(on);
                                  if (e.target.checked) next.add(c.value);
                                  else next.delete(c.value);
                                  const ordered = o.choices.map((ch) => ch.value).filter((v) => next.has(v));
                                  set(tool.id, { options: { ...draft[tool.id].options, [o.id]: ordered.join(",") } });
                                }}
                              />{" "}
                              {c.label}
                            </label>
                          );
                        })}
                      </div>
                      {o.hint && <span className="muted small">{o.hint}</span>}
                    </div>
                  ) : (
                  <label className="form-field" key={o.id}>
                    <span>{o.label}</span>
                    <select
                      className="input"
                      value={draft[tool.id]?.options[o.id] ?? o.default}
                      disabled={!tool.ready}
                      onChange={(e) => set(tool.id, { options: { ...draft[tool.id].options, [o.id]: e.target.value } })}
                    >
                      {o.choices.map((c) => (
                        <option key={c.value} value={c.value} disabled={overLimit(o, c.value)}>
                          {c.label}
                          {overLimit(o, c.value) ? " (over the client's limit)" : ""}
                        </option>
                      ))}
                    </select>
                    {o.hint && <span className="muted small">{o.hint}</span>}
                  </label>
                  ),
                )}
              </div>
            )}
            {tool.safety === "permission" &&
              (permit ? (
                <div className={`permit-note ${permit.status === "active" ? "ok" : ""}`}>
                  <strong>Allowed by {permit.grantedBy}</strong> until {day(permit.until)}: up to {permit.maxUsers} users, {permit.maxMinutes} minutes.{" "}
                  {permit.status === "active"
                    ? "The proof is in place; it is checked again before each test."
                    : permit.status === "scheduled"
                      ? `It starts on ${day(permit.from)}.`
                      : "Waiting for the client's proof file: the test will not run until it is in place."}{" "}
                  Runs only when someone starts a test, never on the schedule.
                </div>
              ) : (
                <div className="tool-optional">
                  <div>
                    <strong>Optional, and off.</strong> The rest of the test runs without it. {tool.name} sends{" "}
                    {tool.permission === "load" ? "many users at once" : "break-in attempts"}, so the owner unlocks it once per system: for our own system, or
                    with a client's written permission.
                  </div>
                  {projectId ? (
                    <a className="btn small primary" href={`#/project/${projectId}?tab=permission`}>
                      Unlock on the Load and attack tab
                    </a>
                  ) : (
                    <span className="muted small">Start this test first; then open the project's Load and attack tab.</span>
                  )}
                </div>
              ))}
            {!tool.ready && <div className="tool-missing">Not available on this server: {tool.notReady}</div>}
            <div className="tool-foot">
              {byConnection(tool) ? (
                <span className="muted small">
                  {projectId ? <a href={`#/project/${projectId}?tab=connections`}>Connections tab</a> : "Connections tab (after the project is made)"}: add the connection to run this
                  check, or switch its checks off there.
                </span>
              ) : (
              <label className="check dark">
                <input
                  type="checkbox"
                  checked={Boolean(draft[tool.id]?.on)}
                  disabled={(!tool.ready || missingFile || needsPermit) && !draft[tool.id]?.on}
                  onChange={(e) => set(tool.id, { on: e.target.checked })}
                />{" "}
                Run {tool.name} in this test{missingFile && !draft[tool.id]?.on ? " (upload the file first)" : ""}
              </label>
              )}
              <a href={tool.homepage} target="_blank" rel="noreferrer" className="small">
                About {tool.name} ↗
              </a>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
