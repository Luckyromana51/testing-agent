import type { ConnectionKind, ConnectionTest, ConnectionView } from "../../src/connections/types.ts";
import type { ManualCase, ManualResult, ManualRound, ManualStatus, RoundCounts } from "../../src/manual.ts";
import type { AgentInfo } from "../../src/agents/types.ts";
import type { ProductInfo } from "../../src/products.ts";
import type { ToolChoice, ToolInfo } from "../../src/tools/types.ts";
import type { HelperInfo } from "../../src/helpers.ts";
import type { AppDevice } from "../../src/mobile/devices.ts";
import type { FarmPhone } from "../../src/mobile/farm.ts";
import type { ModuleInfo } from "../../src/modules.ts";
import type { FlakyIssue, TrendPoint } from "../../src/trends.ts";
import type { Alert, Incident, WatchSummary } from "../../src/watch.ts";
import type { ControlField, LiveAction, Preset, RunControl, SectionId } from "../../src/control.ts";
import type { Permission, PermissionKind, PermissionStatus } from "../../src/permission.ts";
import type {
  ApiScenario,
  AppJourney,
  FixPr,
  RumSummary,
  SeoInput,
  WriteConsent,
  Issue,
  IssueStatus,
  Journey,
  JourneyWatchRun,
  RoleLogin,
  RoleSummary,
  WatchConfig,
  Login,
  LoginSummary,
  PageResult,
  ProductType,
  Project,
  Run,
  RunDiff,
  Schedule,
  Severity,
  TestPlan,
  User,
} from "../../src/types.ts";

/** Round 9: one requirement as the test it becomes, with its expected result. */
export interface RequirementTest {
  n: number;
  requirement: string;
  expected: string;
  how: string;
  manual: boolean;
}

/** Round 9: the project's test plan, whether the owner saved it, and what it becomes in a test. */
export interface TestPlanView {
  plan: TestPlan;
  saved: boolean;
  preview: RequirementTest[];
  goals: string[];
}

/** A run as its report page gets it: with master control's settings in words and its live switches. */
export type RunDetail = Run & { controlSummary?: string[]; liveActions?: LiveAction[]; siteSince?: { new: number; still: number; cameBack: number; fixed: number; notFound?: number; notRetested?: number; falseAlarms?: number; corrected?: number; correctedList?: { id: string; title: string; what: string }[]; runs: number } | null; release?: ReleaseView | null };

/** Round 9: the release summary (the same shape as src/release.ts ReleaseSummary). */
/** Round 10: one test of the project scored against its answer key. */
export interface KeyRelease {
  runId: string;
  at: string;
  version?: number;
  found: number;
  missed: number;
  falseAlarms: number;
  notOnKey: number;
  total: number;
}

export interface ReleaseView {
  decision: "go" | "go-with-risks" | "no-go";
  headline: string;
  reasons: string[];
  coverage: { area: string; status: "tested" | "partly" | "not-tested"; detail: string }[];
  notTested: { what: string; why: string }[];
  risks: { risk: string; level: "critical" | "high" | "medium" | "low"; status: string; confidence?: "high" | "medium" | "low" }[];
  /** Round 10: each plan requirement, the task made from it and its result. */
  trace?: { requirement: string; test: string; result: "passed" | "failed" | "blocked" | "skipped" | "not run" }[];
  /** Round 10: the acceptance sign-off checklist, ticked from the results; "owner" is the owner's own line. */
  signOff?: { item: string; state: "done" | "open" | "owner" }[];
  /** Round 10: risks outside the release (another party's look-alike domain). */
  outside?: { risk: string; level: "critical" | "high" | "medium" | "low"; status: string }[];
}

export interface ControlMeta {
  sections: { id: SectionId; name: string; about: string }[];
  fields: ControlField[];
  presets: Preset[];
}

export type RunSummary = Omit<Run, "result" | "ai" | "progress"> & {
  overallScore?: number;
  pageCount?: number;
  findingCount?: number;
  lastProgress?: string;
  /** Round 7: the pages the test opened, and whether its sign-in worked. */
  pagesTested?: string[];
  signIn?: { ok: boolean };
};

export interface IssueCounts {
  open: Record<Severity, number>;
  byStatus: Record<IssueStatus, number>;
}

export type ProjectSummary = Project & {
  counts: IssueCounts;
  lastRun: RunSummary | null;
  busy: boolean;
  /** Queued behind other tests, not yet running. */
  waiting: boolean;
  /** The saved login, without its secrets. */
  login: LoginSummary | null;
  permissions: PermissionView[];
  /** Other accounts (roles, another company), without their secrets. */
  roles: RoleSummary[];
  /** The project's webhook inbox address, when it is open. */
  hookAddress: string | null;
  /** The API mock server's address, when it is on. */
  mockAddress: string | null;
  /** The real-visitor speed snippet, when it is on. */
  rumSnippet: string | null;
  /** Whether a token for the fix repository is saved (never the token). */
  repoToken: { saved: boolean; username?: string; updatedAt?: string; fromGitLogin?: boolean };
  /** Whether checks that change data may run now, and why. */
  writes: WriteConsent;
};

export interface RumView {
  on: boolean;
  snippet: string | null;
  summary: RumSummary | null;
}

export interface HookMessageView {
  id: number;
  at: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  bytes: number;
}

/** A client's permission for load and attack tests, with where it stands today. */
export type PermissionView = Permission & { status: PermissionStatus };

export interface PermissionDraft {
  hosts: string[];
  kinds: PermissionKind[];
  grantedBy?: string;
  reference?: string;
  writes: boolean;
  maxUsers?: number;
  maxMinutes?: number;
  from?: string;
  until?: string;
  confirm: boolean;
  /** GLV's own system: no client paperwork, the proof file still needed. */
  own?: boolean;
}

export interface ProofCheck {
  host: string;
  ok: boolean;
  method?: "file" | "dns";
  error?: string;
}

export interface ProjectDetail {
  project: ProjectSummary;
  runs: RunSummary[];
  trend: { runId: string; at: string; score: number; diff?: RunDiff }[];
  agents: AgentInfo[];
  trends: TrendPoint[];
  flaky: FlakyIssue[];
  /** Uptime and SSL watch (websites and web apps only). */
  watch: (WatchSummary & { checkUrl: string | null; expectText: string | null; journeys: boolean; journeysEveryMin: number; lastJourneys: JourneyWatchRun | null }) | null;
}

export interface WatchOverview {
  down: { id: string; name: string; url?: string; since: string }[];
  alerts: Alert[];
  incidents: (Incident & { projectName: string })[];
}

export type IssueSummary = Omit<Issue, "history"> & { projectName: string; events: number };
export type IssueDetail = Issue & { projectName?: string };

/** What a tester can enter for a project, depending on the product type. */
export interface TargetFields {
  url?: string;
  specUrl?: string;
  repoUrl?: string;
  branch?: string;
  file?: string;
  fileName?: string;
  maxPages?: number;
  checkLinks?: boolean;
  /** Signed-in apps: a known system's id, or "" to let the test spot it. */
  system?: string;
  /** API: a GraphQL endpoint instead of a REST API file. */
  graphqlUrl?: string;
  /** API: the project is a test server (tests may change data, and clean up). Apps: a test copy. */
  testServer?: boolean;
  soapUrl?: string;
  grpcUrl?: string;
  protoFile?: string;
  protoFileName?: string;
  wsUrl?: string;
  wsMessages?: string;
  contractFile?: string;
  contractFileName?: string;
  /** Where Claude opens fix pull requests (the website's or app's source). */
  fixRepoUrl?: string;
  fixBranch?: string;
  /** A login to save (secrets left empty keep the saved ones), or null to remove it. */
  login?: Partial<Login> | null;
}

export interface Upload {
  file: string;
  fileName: string;
  size: number;
}

/** An outside tool, with whether it is installed on this server. */
export type MetaTool = ToolInfo & { ready: boolean; notReady?: string };

export interface Meta {
  products: ProductInfo[];
  tools: MetaTool[];
  agents: (AgentInfo & { enabled: boolean })[];
  ai: boolean;
  aiSummary: boolean;
  defaultMaxPages: number;
  /** Pages a web test opens at the same time, and the most the server allows. */
  parallelPages: number;
  maxParallel: number;
  /** Tests (projects) run at the same time, and the most allowed. */
  parallelProjects: number;
  maxParallelProjects: number;
  /** Where the login vault's key comes from, and how many logins it holds. */
  vault: { source: "env" | "file"; keyId: string; saved: number; unreadable: number };
  /** Optional modules (inspect screen, visual compare, journeys...) and whether each is on. */
  modules: (ModuleInfo & { on: boolean; ready: boolean })[];
  /** The business systems the signed-in test knows, and their kinds. */
  systems: { id: string; name: string; kind: string }[];
  systemKinds: { id: string; name: string }[];
}

export interface Settings {
  agents: Record<string, boolean>;
  defaultMaxPages: number;
  aiSummary: boolean;
  /** Pages a web test opens at the same time. */
  parallelPages: number;
  maxParallel: number;
  parallelProjects: number;
  modules?: Record<string, boolean>;
}

/** The tests running now and waiting, and how many may run at the same time. */
export interface QueueOverview {
  limit: number;
  maxLimit: number;
  running: { runId: string; projectId?: string; name: string; url: string; startedAt?: string }[];
  waiting: { runId: string; projectId?: string; name: string; url: string }[];
}

export interface Overview {
  projects: number;
  scheduled: number;
  runsTotal: number;
  runsThisWeek: number;
  issues: IssueCounts;
  fixedThisWeek: number;
  queue: { active: number; waiting: number; concurrency: number };
  agents: { total: number; on: number };
  ai: boolean;
  users: number;
  products: { type: ProductType; name: string; available: boolean; projects: number }[];
}

/** A Mac paired with this server, as the owner panel shows it. */
export type DeviceView = AppDevice & { status: string | null; checked: boolean };

export interface HelperView {
  id: string;
  name: string;
  createdAt: string;
  createdBy: string;
  lastSeen: string | null;
  online: boolean;
  info: HelperInfo | null;
  busy: { label: string; since: string } | null;
}

/** Fired when the server says the session is gone, so the app can show the sign-in screen. */
export const UNAUTHORIZED = "glv:unauthorized";

/** loginOff: the server runs with AUTH_DISABLED=1, so there is no sign-in and everyone is the owner. */
export interface AuthState {
  setupNeeded: boolean;
  user: User | null;
  loginOff?: boolean;
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && !url.startsWith("/api/auth/")) window.dispatchEvent(new Event(UNAUTHORIZED));
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export interface ManualRoundSummary {
  id: string;
  name: string;
  tester: string;
  build?: string;
  env?: string;
  createdAt: string;
  finishedAt?: string;
  counts: RoundCounts;
}
export interface ManualProjectView {
  project: { id: string; name: string; type: ProductType; key: string };
  cases: (ManualCase & { on: boolean })[];
  rounds: ManualRoundSummary[];
  history: Record<string, (ManualStatus | null)[]>;
}
export interface ManualOverviewRow {
  id: string;
  name: string;
  type: ProductType;
  cases: number;
  on: number;
  last: ManualRoundSummary | null;
}
export type { ManualCase, ManualResult, ManualRound, ManualStatus, RoundCounts };

/** Where a project stands for the hack agent (the server's hackTarget). */
export type HackState = "ready" | "waiting-proof" | "not-unlocked" | "no-address" | "busy" | "not-supported";
export interface HackTarget {
  projectId: string;
  name: string;
  type: ProductType;
  host?: string;
  state: HackState;
  why: string;
  own?: boolean;
  until?: string;
  tools: string[];
  last?: { runId: string; at: string; status: string; score?: number; findings?: number };
}

/** The project's client connections (Connections tab). Secrets never come back: only whether one is saved. */
export type { ConnectionKind, ConnectionTest, ConnectionView } from "../../src/connections/types.ts";
export interface ConnectionsInfo {
  connections: ConnectionView[];
  mcpTokens: { id: string; name: string; createdAt: string; createdBy: string; lastUsed?: string }[];
  glvMcpUrl: string;
  kinds: { kind: ConnectionKind; label: string }[];
}
export interface ConnectionDraft {
  kind?: ConnectionKind;
  name?: string;
  host?: string;
  port?: number | string;
  username?: string;
  auth?: "key" | "password";
  tunnel?: boolean;
  siteUrl?: string;
  url?: string;
  secretRef?: string;
  checks?: boolean;
  key?: string;
  password?: string;
  token?: string;
}

export interface BugsInfo {
  bugs: import("../../src/bugs.ts").Bug[];
  fixed: { ref: string; title: string }[];
  /** Bugs a person marked as a false alarm: with the rule, pages and reason remembered (round 6). */
  falseAlarms: { key: string; ref: string; title: string; issueId: string; reason: string; pages: string[]; at?: string; by?: string; rule: string; kind?: "intended-public" }[];
  /** What the test could not confirm: not bugs, not in the score, with steps for a person (round 6). */
  manual: import("../../src/types.ts").ManualCheck[];
  outcomes: {
    total: number;
    counts: Record<import("../../src/outcomes.ts").Outcome, number>;
    notTested: import("../../src/outcomes.ts").CheckOutcome[];
    notConnected: import("../../src/outcomes.ts").CheckOutcome[];
    notApplicable: import("../../src/outcomes.ts").CheckOutcome[];
  };
  /** When the last earlier test of the site ran, for the "since the last test" line. */
  lastTestAt: string | null;
  since: { new: number; newPage?: number; still: number; cameBack: number; fixed: number; notFound?: number; notRetested?: number; falseAlarms?: number; unsure?: number; corrected?: number; runs: number } | null;
  score: { overall: number; scores: Record<string, number>; cap?: { score: number; by: string[] }; partial: string[] };
}

export const api = {
  bugs: (runId: string) => call<BugsInfo>("GET", `/api/runs/${runId}/bugs`),
  falseAlarm: (runId: string, key: string, reason: string, undo = false, kind?: "intended-public") => call<{ ok: boolean }>("POST", `/api/runs/${runId}/false-alarm`, { key, reason, undo, ...(kind ? { kind } : {}) }),
  humanCompare: (runId: string) => call<{ compare: import("../../src/human-compare.ts").HumanCompare | null; perRelease?: KeyRelease[] }>("GET", `/api/runs/${runId}/human-compare`),
  saveHumanList: (runId: string, tester: string, text: string, kind: "human" | "key" = "human") => call<{ compare: import("../../src/human-compare.ts").HumanCompare | null; perRelease?: KeyRelease[] }>("POST", `/api/runs/${runId}/human-compare`, { tester, text, kind }),
  draftJourney: (text: string, startUrl?: string) => call<{ steps: string; by: "claude" | "rules"; notes: string[] }>("POST", "/api/journeys/draft", { text, startUrl }),
  connections: (id: string) => call<ConnectionsInfo>("GET", `/api/projects/${id}/connections`),
  addConnection: (id: string, b: ConnectionDraft) => call<ConnectionsInfo & { id: string }>("POST", `/api/projects/${id}/connections`, b),
  updateConnection: (id: string, cid: string, b: ConnectionDraft) => call<ConnectionsInfo>("PATCH", `/api/projects/${id}/connections/${cid}`, b),
  deleteConnection: (id: string, cid: string) => call<ConnectionsInfo>("DELETE", `/api/projects/${id}/connections/${cid}`),
  testConnection: (id: string, cid: string) => call<ConnectionsInfo & { test: ConnectionTest }>("POST", `/api/projects/${id}/connections/${cid}/test`, {}),
  addMcpToken: (id: string, name: string) => call<ConnectionsInfo & { token: string }>("POST", `/api/projects/${id}/mcp-tokens`, { name }),
  deleteMcpToken: (id: string, tid: string) => call<ConnectionsInfo>("DELETE", `/api/projects/${id}/mcp-tokens/${tid}`),
  authState: () => call<AuthState>("GET", "/api/auth/state"),
  setup: (b: { name: string; email: string; password: string }) => call<{ user: User }>("POST", "/api/auth/setup", b),
  login: (b: { email: string; password: string }) => call<{ user: User }>("POST", "/api/auth/login", b),
  logout: () => call("POST", "/api/auth/logout", {}),
  changePassword: (b: { current: string; password: string }) => call("POST", "/api/auth/password", b),

  meta: () => call<Meta>("GET", "/api/meta"),

  projects: () => call<ProjectSummary[]>("GET", "/api/projects"),
  saveRole: (id: string, b: Partial<Omit<RoleLogin, "login">> & { login: Partial<Login> }) => call<RoleSummary>("POST", `/api/projects/${id}/roles`, b),
  deleteRole: (id: string, rid: string) => call("DELETE", `/api/projects/${id}/roles/${rid}`),
  testLogin: (id: string) => call<NonNullable<ProjectSummary["lastSignIn"]>>("POST", `/api/projects/${id}/test-login`, {}),
  hooks: (id: string) => call<{ address: string | null; messages: HookMessageView[] }>("GET", `/api/projects/${id}/hooks`),
  openHooks: (id: string, b: { fresh?: boolean; clear?: boolean } = {}) => call<{ address: string; messages: HookMessageView[] }>("POST", `/api/projects/${id}/hooks`, b),
  closeHooks: (id: string) => call("DELETE", `/api/projects/${id}/hooks`),
  watchJourneysNow: (id: string) => call<JourneyWatchRun | null>("POST", `/api/projects/${id}/watch/journeys`, {}),
  project: (id: string) => call<ProjectDetail>("GET", `/api/projects/${id}`),
  createProject: (b: { name: string; type: ProductType; schedule: Schedule; tools?: ToolChoice[]; agents?: Record<string, boolean> } & TargetFields) =>
    call<{ project: ProjectSummary; run: Run }>("POST", "/api/projects", b),
  updateProject: (
    id: string,
    b: Partial<{ name: string; schedule: Schedule; tools: ToolChoice[]; journeys: Journey[]; watch: WatchConfig; apiScenarios: ApiScenario[]; appJourneys: AppJourney[]; mock: boolean | "new" | null } & TargetFields>,
  ) =>
    call<ProjectSummary>("PATCH", `/api/projects/${id}`, b),
  /** Sends a file as the raw request body; returns the stored name to put in the project. */
  upload: async (file: File, onProgress?: (pct: number) => void) =>
    new Promise<Upload>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/uploads");
      xhr.setRequestHeader("content-type", "application/octet-stream");
      xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
      xhr.onload = () => {
        const data = JSON.parse(xhr.responseText || "{}");
        if (xhr.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED));
        if (xhr.status >= 400) reject(new Error(data.error ?? `Upload failed (${xhr.status})`));
        else resolve(data as Upload);
      };
      xhr.onerror = () => reject(new Error("The upload was interrupted. Check the connection and try again."));
      xhr.send(file);
    }),
  watchCheck: (id: string) => call<WatchSummary>("POST", `/api/projects/${id}/watch/check`, {}),
  watchOverview: () => call<WatchOverview>("GET", "/api/watch"),
  deleteProject: (id: string) => call("DELETE", `/api/projects/${id}`),
  retest: (id: string) => call<Run>("POST", `/api/projects/${id}/runs`, { trigger: "retest" }),
  addPermission: (id: string, b: PermissionDraft) =>
    call<{ project: ProjectSummary; permissionId: string; checks: ProofCheck[] }>("POST", `/api/projects/${id}/permissions`, b),
  checkPermission: (id: string, pid: string) => call<{ project: ProjectSummary; checks: ProofCheck[] }>("POST", `/api/projects/${id}/permissions/${pid}/check`, {}),
  revokePermission: (id: string, pid: string) => call<ProjectSummary>("POST", `/api/projects/${id}/permissions/${pid}/revoke`, {}),

  control: () => call<ControlMeta>("GET", "/api/control"),
  savePreset: (b: { name: string; about?: string; control: RunControl }) => call<Preset>("POST", "/api/control/presets", b),
  deletePreset: (id: string) => call("DELETE", `/api/control/presets/${id}`),
  saveProjectControl: (id: string, control: RunControl) => call<{ control: RunControl | null; summary: string[] }>("PUT", `/api/projects/${id}/control`, { control }),
  checkControl: (id: string, control: RunControl) => call<{ control: RunControl; summary: string[] }>("POST", `/api/projects/${id}/control/check`, { control }),
  startControlled: (id: string, control: RunControl, preset?: string) => call<Run>("POST", `/api/projects/${id}/runs/controlled`, { control, preset }),
  hack: () => call<{ tools: string[]; targets: HackTarget[] }>("GET", "/api/hack"),
  startHack: (b: { projectIds: string[]; tools: ToolChoice[]; maxPages?: number }) =>
    call<{ started: { projectId: string; name: string; runId: string }[]; skipped: { projectId: string; name: string; why: string }[] }>("POST", "/api/hack/runs", b),
  liveControl: (id: string, action: LiveAction, slot?: number) => call<Run>("POST", `/api/runs/${id}/control`, { action, slot }),
  run: (id: string) => call<RunDetail>("GET", `/api/runs/${id}`),
  deleteRun: (id: string) => call("DELETE", `/api/runs/${id}`),
  cancelRun: (id: string) => call<Run>("POST", `/api/runs/${id}/cancel`),
  summarise: (id: string) => call<Run>("POST", `/api/runs/${id}/summary`),
  artifact: (id: string, file: string) => `/api/runs/${id}/artifacts/${file}`,
  approvePicture: (id: string, index: number, view: "desktop" | "phone") =>
    call<{ ok: true; visual: NonNullable<PageResult["visual"]> }>("POST", `/api/runs/${id}/pages/${index}/approve`, { view }),

  issues: (projectId?: string) => call<IssueSummary[]>("GET", `/api/issues${projectId ? `?projectId=${projectId}` : ""}`),
  issue: (id: string) => call<IssueDetail>("GET", `/api/issues/${id}`),
  updateIssue: (id: string, b: Partial<{ status: IssueStatus; assignee: string; comment: string }>) =>
    call<IssueDetail>("PATCH", `/api/issues/${id}`, b),

  overview: () => call<Overview>("GET", "/api/owner/overview"),
  settings: () => call<Settings>("GET", "/api/owner/settings"),
  queue: () => call<QueueOverview>("GET", "/api/queue"),
  updateSettings: (b: Partial<Settings>) => call<Settings>("PATCH", "/api/owner/settings", b),
  users: () => call<User[]>("GET", "/api/owner/users"),
  addUser: (b: { name: string; email: string; password: string; role: "owner" | "member" }) =>
    call<User>("POST", "/api/owner/users", b),
  removeUser: (id: string) => call("DELETE", `/api/owner/users/${id}`),
  helpers: () => call<{ helpers: HelperView[]; queued: number }>("GET", "/api/owner/helpers"),
  addHelper: (name: string) => call<{ helper: HelperView; token: string }>("POST", "/api/owner/helpers", { name }),
  removeHelper: (id: string) => call("DELETE", `/api/owner/helpers/${id}`),
  helperDownload: "/api/owner/helpers/download",
  devices: (check = false) => call<{ devices: DeviceView[] }>("GET", `/api/owner/devices${check ? "?check=1" : ""}`),
  addDevice: (d: Partial<AppDevice>) => call<{ device: AppDevice }>("POST", "/api/owner/devices", d),
  updateDevice: (id: string, d: Partial<AppDevice>) => call<{ device: AppDevice }>("PUT", `/api/owner/devices/${id}`, d),
  removeDevice: (id: string) => call("DELETE", `/api/owner/devices/${id}`),
  farm: () => call<{ phones: FarmPhone[]; notes: string[] }>("GET", "/api/owner/farm"),
  useFarmPhone: (source: FarmPhone["source"], serial: string) => call<{ device: AppDevice }>("POST", "/api/owner/farm/use", { source, serial }),
  releaseFarmPhone: (id: string) => call("POST", `/api/owner/farm/release/${id}`),

  /** API projects: approve a test's API file as the new version, the Postman file, and the mock server. */
  approveApiFile: (runId: string) => call<{ ok: true }>("POST", `/api/runs/${runId}/api-baseline`, {}),
  postmanUrl: (runId: string) => `/api/runs/${runId}/postman`,
  rum: (id: string) => call<RumView>("GET", `/api/projects/${id}/rum`),
  setRum: (id: string, b: { on?: boolean; clear?: boolean; fresh?: boolean }) => call<RumView>("POST", `/api/projects/${id}/rum`, b),
  saveSeo: (id: string, b: SeoInput) => call<ProjectSummary>("PUT", `/api/projects/${id}/seo`, b),
  /** Round 9: the project's test plan (drafted from the last test until the owner saves it). */
  testPlan: (id: string) => call<TestPlanView>("GET", `/api/projects/${id}/test-plan`),
  draftTestPlan: (id: string) => call<TestPlanView>("POST", `/api/projects/${id}/test-plan/draft`, {}),
  saveTestPlan: (id: string, plan: Pick<TestPlan, "purpose" | "users" | "journeys" | "risks" | "requirements">) => call<TestPlanView>("PUT", `/api/projects/${id}/test-plan`, plan),
  resetTestPlan: (id: string) => call<TestPlanView>("DELETE", `/api/projects/${id}/test-plan`),
  previewRequirements: (requirements: string) => call<RequirementTest[]>("POST", "/api/test-plan/preview", { requirements }),
  saveRepoToken: (id: string, b: { username?: string; token: string }) => call<ProjectSummary>("PUT", `/api/projects/${id}/repo-token`, b),
  deleteRepoToken: (id: string) => call<ProjectSummary>("DELETE", `/api/projects/${id}/repo-token`),
  askFix: (issueId: string) => call<{ started: boolean }>("POST", `/api/issues/${issueId}/fix`, {}),
  fixStatus: (issueId: string) => call<{ working: boolean; prs: FixPr[] }>("GET", `/api/issues/${issueId}/fix`),
  mock: (id: string) => call<MockView>("GET", `/api/projects/${id}/mock`),
  manualOverview: () => call<ManualOverviewRow[]>("GET", "/api/manual"),
  manual: (projectId: string) => call<ManualProjectView>("GET", `/api/projects/${projectId}/manual`),
  manualSwitch: (projectId: string, b: { on?: string[]; off?: string[]; all?: boolean }) => call<{ on: number; total: number }>("PATCH", `/api/projects/${projectId}/manual`, b),
  manualAddCase: (projectId: string, b: { title: string; steps: string; expected?: string; section?: string }) => call<ManualCase>("POST", `/api/projects/${projectId}/manual/cases`, b),
  manualDeleteCase: (projectId: string, caseId: string) => call("DELETE", `/api/projects/${projectId}/manual/cases/${encodeURIComponent(caseId)}`),
  manualStart: (projectId: string, b: { name?: string; build?: string; env?: string; only?: "failed" }) => call<ManualRound>("POST", `/api/projects/${projectId}/manual/rounds`, b),
  manualRound: (rid: string) => call<{ round: ManualRound; counts: RoundCounts; project: { id: string; name: string; type: ProductType; key: string } }>("GET", `/api/manual/rounds/${rid}`),
  manualUpdateRound: (rid: string, b: { finished?: boolean; name?: string; build?: string; env?: string }) => call<{ round: ManualRound; counts: RoundCounts }>("PATCH", `/api/manual/rounds/${rid}`, b),
  manualDeleteRound: (rid: string) => call("DELETE", `/api/manual/rounds/${rid}`),
  manualMark: (rid: string, caseId: string, b: { status?: ManualStatus | null; note?: string }) =>
    call<{ result: ManualResult | null; counts: RoundCounts }>("PUT", `/api/manual/rounds/${rid}/results/${encodeURIComponent(caseId)}`, b),
  manualShot: (rid: string, caseId: string, dataUrl: string) => call<{ file: string; result: ManualResult }>("POST", `/api/manual/rounds/${rid}/results/${encodeURIComponent(caseId)}/shots`, { dataUrl }),
  manualDeleteShot: (rid: string, caseId: string, file: string) => call("DELETE", `/api/manual/rounds/${rid}/results/${encodeURIComponent(caseId)}/shots/${file}`),
  manualIssue: (rid: string, caseId: string, severity: string) => call<{ key: string; id: string }>("POST", `/api/manual/rounds/${rid}/results/${encodeURIComponent(caseId)}/issue`, { severity }),

};

export interface MockView {
  address: string | null;
  ready: boolean;
  endpoints?: number;
  calls: { at: string; method: string; path: string; status: number; problems?: string[] }[];
}
