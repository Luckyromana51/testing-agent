import { useState } from "react";
import type { ApiAuthType, Login, LoginKind, LoginSummary, ProductType } from "../../../src/types.ts";
import { api } from "../api.ts";
import { PasswordInput } from "../ui.tsx";

export type LoginDraft = Partial<Login>;

const WEB_TYPES: ProductType[] = ["website", "ecommerce", "webapp", "saas", "crm"];

export function loginKind(type: ProductType): LoginKind | undefined {
  if (WEB_TYPES.includes(type)) return "web";
  if (type === "api") return "api";
  if (type === "code") return "git";
  if (type === "android" || type === "ios") return "app";
  return undefined;
}

/** The question that turns the login section on, per product. */
export const LOGIN_QUESTION: Record<LoginKind, string> = {
  web: "Sign in first and test the pages behind the login",
  api: "The API needs a key or token",
  git: "The repository is private (needs an access token)",
  app: "The app has a sign-in screen: sign in on the test phone",
};

/** One line on what is saved, for the project page. Never shows a secret. */
export function describeLogin(l: LoginSummary): string {
  if (l.kind === "web") return `Signs in as ${l.username}${l.roleName ? ` (${l.roleName})` : ""} at ${l.loginUrl}${l.hasTotp || l.codeFrom ? ", with a two-step code" : ""}${l.steps ? ", with sign-in steps" : ""}`;
  if (l.kind === "app") return `Signs in to the app as ${l.username} on the test phone`;
  if (l.kind === "git") return `Uses an access token${l.username ? ` for ${l.username}` : ""}`;
  if (l.authType === "basic") return `Basic login as ${l.username}`;
  if (l.authType === "header") return `Sends a key in the ${l.paramName} header`;
  if (l.authType === "query") return `Sends a key in the ${l.paramName} query parameter`;
  if (l.authType === "oauth2") return `Gets an OAuth2 token (client ${l.username}) from ${l.tokenUrl}`;
  if (l.authType === "login") return `Signs in as ${l.username} at ${l.tokenUrl} and uses the token it gets`;
  return "Sends a bearer token";
}

const SECRET_NOTE =
  "Kept encrypted on GLV's server. It is only unlocked while a test runs, never shown again, and hidden from reports.";

/** The login fields for a product: a sign-in form, an API key or token, or a Git access token. */
export function LoginFields({
  kind,
  value,
  onChange,
  saved,
}: {
  kind: LoginKind;
  value: LoginDraft;
  onChange: (v: LoginDraft) => void;
  saved?: LoginSummary | null;
}) {
  const set = (patch: LoginDraft) => onChange({ ...value, ...patch });
  const keep = saved && saved.kind === kind && !saved.unreadable ? saved : undefined;
  const field = (key: keyof Login, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="form-field">
      <span>{label}</span>
      {props.type === "password" ? (
        <PasswordInput
          className="input"
          value={(value[key] as string | undefined) ?? ""}
          onChange={(e) => set({ [key]: e.target.value })}
          spellCheck={false}
          {...Object.fromEntries(Object.entries(props).filter(([k]) => k !== "type"))}
        />
      ) : (
        <input
          className="input"
          value={(value[key] as string | undefined) ?? ""}
          onChange={(e) => set({ [key]: e.target.value })}
          autoComplete="off"
          spellCheck={false}
          {...props}
        />
      )}
    </label>
  );
  const secret = (key: "password" | "token" | "totpSecret", label: string, isSaved: boolean | undefined, placeholder = "") =>
    field(key, label, {
      type: "password",
      autoComplete: "new-password",
      placeholder: isSaved ? "Saved. Leave empty to keep it" : placeholder,
    });

  if (kind === "app") {
    return (
      <div className="login-fields">
        <div className="form-row">
          <div className="grow">{field("username", "User name, email or phone", { placeholder: "tester@client.com" })}</div>
          <div className="grow">{secret("password", "Password", keep?.hasPassword)}</div>
        </div>
        <div className="muted small">The test phone types these on the app's sign-in screen, then taps Sign in. Journeys can use them as {"{{username}}"} and {"{{password}}"}. {SECRET_NOTE}</div>
      </div>
    );
  }
  if (kind === "web") {
    return (
      <div className="login-fields">
        {field("loginUrl", "Sign-in page address", { placeholder: "https://app.example.com/login" })}
        <div className="form-row">
          <div className="grow">{field("username", "User name or email", { placeholder: "tester@client.com" })}</div>
          <div className="grow">{secret("password", "Password", keep?.hasPassword)}</div>
        </div>
        <div className="form-row">
          <div className="grow">{field("successText", "Text that shows once signed in (optional)", { placeholder: "Sign out, or the user's name" })}</div>
          <div>{field("roleName", "This account's role (optional)", { placeholder: "Admin" })}</div>
        </div>
        <details className="login-advanced" open={Boolean(value.codeFrom || value.totpSecret || keep?.hasTotp || keep?.codeFrom)}>
          <summary>Two-step sign-in (one-time code)</summary>
          <label className="form-field">
            <span>Where the code comes from</span>
            <select className="input" value={value.codeFrom ?? keep?.codeFrom ?? ""} onChange={(e) => set({ codeFrom: (e.target.value || undefined) as Login["codeFrom"] })}>
              <option value="">The account has no two-step sign-in</option>
              <option value="totp">An authenticator app (Google Authenticator, Microsoft Authenticator...)</option>
              <option value="email">An email to the test mailbox</option>
            </select>
          </label>
          {(value.codeFrom ?? keep?.codeFrom) === "totp" &&
            secret("totpSecret", "Two-step secret (the text under the QR code, or the otpauth:// address)", keep?.hasTotp, "JBSW Y3DP EHPK 3PXP")}
          {(value.codeFrom ?? keep?.codeFrom) === "email" && (
            <div className="note">Turn on the test mailbox in Owner panel &gt; Modules, and give the test account an email address the mailbox catches.</div>
          )}
        </details>
        <details className="login-advanced" open={Boolean(value.usernameSelector || value.passwordSelector || value.submitSelector || value.steps || keep?.steps)}>
          <summary>Unusual sign-in? Point at the fields, or write the sign-in steps</summary>
          <div className="form-row">
            <div className="grow">{field("usernameSelector", "User name field (CSS)", { placeholder: "#email" })}</div>
            <div className="grow">{field("passwordSelector", "Password field (CSS)", { placeholder: "#password" })}</div>
            <div className="grow">{field("submitSelector", "Sign-in button (CSS)", { placeholder: "button.login" })}</div>
          </div>
          <label className="form-field">
            <span>Sign-in steps, for several pages or a company picker (journey words)</span>
            <textarea
              className="input code"
              rows={5}
              value={value.steps ?? keep?.steps ?? ""}
              onChange={(e) => set({ steps: e.target.value })}
              placeholder={"fill Email = {{username}}\nclick Next\nfill Password = {{password}}\nclick Sign in\nclick Acme Pvt Ltd"}
              spellCheck={false}
            />
          </label>
        </details>
        <div className="note">
          Use a test account, not a real customer's. The test signs in with this ID and password, then opens every screen of the app
          (a full system test). CAPTCHAs stop automated sign-in: turn them off on the test server. While signed in, the agents only
          look: they never press buttons that save, send or delete, or open log-out, delete or cancel links. {SECRET_NOTE}
        </div>
      </div>
    );
  }

  if (kind === "api") {
    const type = (value.authType ?? "bearer") as ApiAuthType;
    const sameType = keep?.authType === type;
    return (
      <div className="login-fields">
        <label className="form-field">
          <span>How the API key is sent</span>
          <select className="input" value={type} onChange={(e) => set({ authType: e.target.value as ApiAuthType })}>
            <option value="bearer">Bearer token (Authorization: Bearer …)</option>
            <option value="header">In a header (like X-API-Key)</option>
            <option value="query">In the address (like ?api_key=…)</option>
            <option value="basic">User name and password (basic)</option>
            <option value="oauth2">OAuth2 client credentials (gets a token first)</option>
            <option value="login">A sign-in call (POST user name and password, use the token it gives)</option>
          </select>
        </label>
        {type === "oauth2" || type === "login" ? (
          <>
            {field("tokenUrl", type === "oauth2" ? "Token address" : "Sign-in call address", { placeholder: type === "oauth2" ? "https://auth.example.com/oauth/token" : "https://api.example.com/auth/login" })}
            <div className="form-row">
              <div className="grow">{field("username", type === "oauth2" ? "Client id" : "User name or email")}</div>
              <div className="grow">{secret("password", type === "oauth2" ? "Client secret" : "Password", sameType && keep?.hasPassword)}</div>
            </div>
            <div className="form-row">
              {type === "oauth2" ? (
                <div className="grow">{field("scope", "Scopes (optional)", { placeholder: "read:orders read:customers" })}</div>
              ) : (
                <div className="grow">{field("tokenPath", "Where the token is in the answer (optional)", { placeholder: "$.data.access_token" })}</div>
              )}
              <div>{field("paramName", "Send it in header (optional)", { placeholder: "Authorization" })}</div>
            </div>
            <div className="note">The token is fetched at the start of each test, and fetched again once if it runs out during the test.</div>
          </>
        ) : type === "basic" ? (
          <div className="form-row">
            <div className="grow">{field("username", "User name")}</div>
            <div className="grow">{secret("password", "Password", sameType && keep?.hasPassword)}</div>
          </div>
        ) : (
          <div className="form-row">
            {(type === "header" || type === "query") && (
              <div>{field("paramName", type === "header" ? "Header name" : "Parameter name", { placeholder: type === "header" ? "X-API-Key" : "api_key" })}</div>
            )}
            <div className="grow">{secret("token", type === "bearer" ? "Token" : "Key", sameType && keep?.hasToken)}</div>
          </div>
        )}
        <div className="note">
          On a live API still only read-only GET requests. The endpoints that need a login are also called once without it, to check
          they refuse strangers, and a token that is a JWT is checked too. {SECRET_NOTE}
        </div>
      </div>
    );
  }

  return (
    <div className="login-fields">
      <div className="form-row">
        <div className="grow">{secret("token", "Access token", keep?.hasToken, "ghp_… or glpat-…")}</div>
        <div>{field("username", "User name (optional)", { placeholder: "for Bitbucket" })}</div>
      </div>
      <div className="note">
        Make a read-only token: on GitHub a fine-grained token with Contents: Read for this repository; on GitLab a
        project token with read_repository. It is sent only to the repository's own host. {SECRET_NOTE}
      </div>
    </div>
  );
}

/** The login card on a project page: what is saved, and a form to add, change or remove it. */
export function ProjectLogin({
  projectId,
  kind,
  saved,
  onSaved,
  lastSignIn,
}: {
  projectId: string;
  kind: LoginKind;
  saved: LoginSummary | null;
  onSaved: () => void;
  /** Round 7: the last sign-in (from the last test, or "Test login"). */
  lastSignIn?: { ok: boolean; at: string; proof?: string; error?: string };
}) {
  const [testing, setTesting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<LoginDraft>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const start = () => {
    const { hasPassword: _p, hasToken: _t, hasTotp: _h, unreadable: _u, updatedAt: _d, ...rest } = saved ?? ({} as LoginSummary);
    setDraft(saved && !saved.unreadable ? rest : {});
    setError("");
    setEditing(true);
  };
  const send = async (login: LoginDraft | null) => {
    setBusy(true);
    setError("");
    try {
      await api.updateProject(projectId, { login: login && { ...login, kind } });
      setEditing(false);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card login-card">
      <div className="login-head">
        <div className="grow">
          <div className="stat-label">Login</div>
          {saved ? (
            saved.unreadable ? (
              <div className="error-text">
                Saved with a different SECRET_KEY, so it cannot be unlocked. Enter it again.
              </div>
            ) : (
              <div>
                {describeLogin(saved)}
                <span className="muted small"> · saved {new Date(saved.updatedAt).toLocaleDateString()}</span>
                {kind === "web" && lastSignIn && (
                  <div className="small" title={lastSignIn.ok ? lastSignIn.proof : lastSignIn.error}>
                    Last sign-in:{" "}
                    {lastSignIn.ok ? (
                      <span className="signin-ok">OK</span>
                    ) : (
                      <span className="signin-bad">failed</span>
                    )}
                    <span className="muted"> · {new Date(lastSignIn.at).toLocaleString()}</span>
                    {!lastSignIn.ok && lastSignIn.error && <div className="error-text">{lastSignIn.error}</div>}
                    {lastSignIn.ok && lastSignIn.proof && <span className="muted"> · checked: {lastSignIn.proof}</span>}
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="muted">
              {kind === "web"
                ? "No login: the agents test what visitors see without signing in."
                : kind === "api"
                  ? "No key: the endpoints are called without logging in."
                  : kind === "app"
                    ? "No login: the test phone checks the screens it can reach before sign-in."
                    : "No token: only public repositories can be opened."}
            </div>
          )}
        </div>
        {!editing && error && <div className="error">{error}</div>}
        {!editing && (
          <div className="login-actions">
            <button className="btn" onClick={start}>
              {saved ? "Change" : "Add a login"}
            </button>
            {saved && kind === "web" && !saved.unreadable && (
              <button
                className="btn ghost"
                disabled={testing}
                title="Signs in now in a new browser and checks the user name, sign-out button or account menu shows"
                onClick={async () => {
                  setTesting(true);
                  setError("");
                  try {
                    await api.testLogin(projectId);
                    onSaved();
                  } catch (err) {
                    setError((err as Error).message);
                  } finally {
                    setTesting(false);
                  }
                }}
              >
                {testing ? "Testing…" : "Test login"}
              </button>
            )}
            {saved && (
              <button
                className="btn ghost danger"
                disabled={busy}
                onClick={() => window.confirm("Remove the saved login from this project?") && send(null)}
              >
                Remove
              </button>
            )}
          </div>
        )}
      </div>
      {editing && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            send(draft);
          }}
        >
          <LoginFields kind={kind} value={draft} onChange={setDraft} saved={saved} />
          <div className="form-actions">
            <button className="btn primary" disabled={busy}>
              {busy ? "Saving…" : "Save login"}
            </button>
            <button type="button" className="btn ghost" onClick={() => setEditing(false)}>
              Cancel
            </button>
            {error && <div className="error">{error}</div>}
          </div>
        </form>
      )}
    </div>
  );
}
