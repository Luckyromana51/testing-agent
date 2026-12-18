import { applyPurpose, variantKey } from "../scope.js";
import { classifyReason } from "../outcomes.js";
import { onlyDemoFiles, onlyInfraCookies } from "../infra-noise.js";
import { aiTesterTool } from "./ai-tester.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { CONNECTION_TOOLS } from "../connections/tools.js";
import path from "node:path";
import { checkProof, hasPermission, permitFor, PERMISSION_KINDS, provenDomains, type Permission } from "../permission.js";
import { moduleOn, MODULES } from "../modules.js";
import { finding } from "../runner/finding.js";
import { scoreFindings } from "../runner/score.js";
import { gateSevere, splitManual } from "../manual-checks.js";
import type { ConnectionKind } from "../connections/types.js";
import { onByDefault } from "./defaults.js";
import type { AgentStat, AppJourney, Category, Finding, Login, ProductType, ProjectTarget, RoleLogin, ScanResult } from "../types.js";
import { redact } from "../vault.js";
import { byoTool } from "./byo.js";
import { gitleaksTool } from "./gitleaks.js";
import { jmeterTool } from "./jmeter.js";
import { k6Tool } from "./k6.js";
import { lighthouseTool } from "./lighthouse.js";
import { newmanTool } from "./newman.js";
import { opengrepTool } from "./opengrep.js";
import { osvTool } from "./osv.js";
import { probesTool } from "./probes.js";
import { schemathesisTool } from "./schemathesis.js";
import { sourceDirFor, specFileFor } from "./source.js";
import { trivyTool } from "./trivy.js";
import { nucleiTool } from "./nuclei.js";
import { testsslTool } from "./testssl.js";
import type { Tool, ToolChoice, ToolContext, ToolFinding, ToolInfo, ToolOutput, ToolStat } from "./types.js";
import { vnuTool } from "./vnu.js";
import { iosSimulatorTool, safariTool, voiceOverTool } from "./mac.js";
import { appiumTool } from "./appium.js";
import { zapActiveTool, zapTool } from "./zap.js";
import { attackTool } from "./attack/index.js";
import { portsTool, surfaceTool } from "./surface.js";
import { malwareTool } from "./malware.js";
import { verapdfTool } from "./verapdf.js";
import { aiRedTeamTool } from "./ai-redteam/index.js";
import { browserMatrixTool } from "./browser-matrix.js";
import { mobileRuntimeTool, mobsfTool } from "./mobile-security.js";
import { replayTool } from "./replay.js";
import { aiEvalTool } from "./ai-eval.js";
import { mcpAttackTool } from "./mcp-attack.js";
import { lookalikeTool } from "./lookalike.js";
import { raceTool } from "./race.js";
import { cloudTool } from "./cloud.js";
import { chaosTool } from "./chaos.js";
import { mutationTool } from "./mutation.js";
import { sbomTool } from "./sbom.js";
import { unitTestsTool } from "./unit-tests.js";
import { pairwiseTool } from "./pairwise.js";
import { openapiDiffTool } from "./openapi-diff.js";
import { apiMockTool } from "./api-mock.js";
import { paymentsTool } from "./payments.js";
import { emailRenderTool } from "./email-render.js";
import { exportCodeTool } from "./export-code.js";
import { vpatTool } from "./vpat.js";
import { regionSpeedTool } from "./region-speed.js";
import { inAppBrowserTool } from "./inapp-browser.js";
import { appPerfTool } from "./app-perf.js";
import { deeplinkRunTool } from "./deeplink-run.js";
import { maestroTool } from "./maestro.js";
import { talkbackTool } from "./talkback.js";
import { browserExtTool, codeFuzzTool, desktopAppTool, iacTool, modelSecurityTool } from "./p3-code.js";
import { pageWatchTool, printLayoutTool, webrtcTool } from "./p3-web.js";
import { dataQualityTool, queuesTool, reconciliationTool, tracingTool } from "./p3-api.js";
import { dbCodeTool, drDrillTool, k8sTool, logSeoTool } from "./p3-ops.js";
import { aiCostTool, backlinksTool, iapTool, messagingTool, pqcTool, soc2Tool, storeListingTool } from "./p3-misc.js";
import { iastTool } from "./p4-security.js";
import { aiVisibilityTool, rankTrackingTool } from "./p4-seo.js";
import { deviceMatrixTool, gameTestTool, windowsBrowserTool } from "./p4-device.js";
import { pushSendTool, trackerExportTool, voiceBotTool } from "./p4-integrate.js";

export type { ToolChoice, ToolInfo, ToolStat } from "./types.js";

/** Every outside tool the platform can run, in the order of their tabs. Add new tools here. */
export const TOOLS: Tool[] = [
  // Websites and web apps. The AI tester first: it tests what the product does, like a person.
  aiTesterTool,
  lighthouseTool,
  vnuTool,
  zapTool,
  nucleiTool,
  testsslTool,
  // Hacked sites, the client's other servers, and documents (2026 gap report, wave 1).
  malwareTool,
  surfaceTool,
  lookalikeTool,
  verapdfTool,
  browserMatrixTool,
  aiEvalTool,
  emailRenderTool,
  pairwiseTool,
  exportCodeTool,
  vpatTool,
  regionSpeedTool,
  inAppBrowserTool,
  // 2026 gap report, wave 3 (P3) web checks.
  printLayoutTool,
  webrtcTool,
  pageWatchTool,
  aiCostTool,
  messagingTool,
  pqcTool,
  soc2Tool,
  backlinksTool,
  // 2026 gap report, wave 4 (previously-deferred items, now in-house / free).
  rankTrackingTool,
  aiVisibilityTool,
  windowsBrowserTool,
  deviceMatrixTool,
  gameTestTool,
  voiceBotTool,
  trackerExportTool,
  // Optional module: the client's own Playwright tests.
  byoTool,
  // Only with the client's written permission: attacks, then load (GLV's probes first, so ZAP's
  // copies of the same holes fold into them). The attack agent runs the deeper, orchestrated pen test.
  probesTool,
  attackTool,
  aiRedTeamTool,
  portsTool,
  mcpAttackTool,
  raceTool,
  chaosTool,
  zapActiveTool,
  k6Tool,
  jmeterTool,
  // APIs
  schemathesisTool,
  newmanTool,
  replayTool,
  openapiDiffTool,
  apiMockTool,
  paymentsTool,
  // 2026 gap report, wave 3 (P3) API/data checks.
  reconciliationTool,
  dataQualityTool,
  queuesTool,
  tracingTool,
  // Source code
  gitleaksTool,
  opengrepTool,
  osvTool,
  trivyTool,
  mutationTool,
  cloudTool,
  sbomTool,
  unitTestsTool,
  // 2026 gap report, wave 3 (P3) code checks.
  modelSecurityTool,
  iacTool,
  codeFuzzTool,
  browserExtTool,
  desktopAppTool,
  // 2026 gap report, wave 4 (code): in-house IAST taint scan + runtime hook.
  iastTool,
  // On GLV's Mac helper: real Safari and VoiceOver for websites, the iOS Simulator for iOS apps.
  safariTool,
  voiceOverTool,
  iosSimulatorTool,
  // Mobile apps on a test phone (Appium), GLV's MobSF server, and runtime security on a test phone.
  appiumTool,
  mobsfTool,
  mobileRuntimeTool,
  appPerfTool,
  deeplinkRunTool,
  maestroTool,
  talkbackTool,
  storeListingTool,
  iapTool,
  // 2026 gap report, wave 4 (mobile): test push send through the client's own FCM/APNs.
  pushSendTool,
  // Client connections (Connections tab): the client's server over SSH, their Hostinger account, their MCP server.
  ...CONNECTION_TOOLS,
  // 2026 gap report, wave 3 (P3) ops checks over the client's SSH connection.
  k8sTool,
  logSeoTool,
  drDrillTool,
  dbCodeTool,
];

export const toolById = (id: string) => TOOLS.find((t) => t.id === id);

export function toolsFor(product: ProductType): Tool[] {
  return TOOLS.filter((t) => t.products.includes(product));
}

/** What the dashboard shows of a tool (no functions). */
export function describeTool(t: Tool): ToolInfo {
  const { ready: _r, run: _run, ...info } = t;
  // Options can be worked out when asked (the test phones on this server), so read them now.
  return { ...info, ...(t.options ? { options: t.options } : {}) };
}

let cache: { at: number; status: Record<string, string | null> } | undefined;

/**
 * Which tools are installed on this server: null when ready, else why not. Checked once a minute;
 * tools on the Mac helper every time, since a Mac comes and goes.
 */
export async function toolStatus(fresh = false): Promise<Record<string, string | null>> {
  const check = async (t: Tool) => [t.id, await t.ready().catch((e: Error) => e.message)] as const;
  if (fresh || !cache || Date.now() - cache.at >= 60_000) {
    const entries = await Promise.all(TOOLS.filter((t) => !t.needsMac && !t.needsDevice).map(check));
    cache = { at: Date.now(), status: Object.fromEntries(entries) };
  }
  return { ...cache.status, ...Object.fromEntries(await Promise.all(TOOLS.filter((t) => t.needsMac || t.needsDevice).map(check))) };
}

/**
 * Checks the tools a tester chose: known, fitting the product, and with valid options. Tools that
 * load or attack a site need the client's written permission on the project (permissions), within
 * its limits; a new project has none yet.
 */
export function cleanChoices(product: ProductType, input: unknown, permissions?: Permission[]): ToolChoice[] {
  if (!Array.isArray(input)) throw new Error("tools must be a list.");
  const out: ToolChoice[] = [];
  for (const raw of input) {
    const c = (typeof raw === "string" ? { id: raw } : raw) as ToolChoice;
    const tool = c && typeof c.id === "string" ? toolById(c.id) : undefined;
    if (!tool) throw new Error(`Unknown tool: ${String(c?.id ?? raw)}.`);
    if (!tool.products.includes(product)) throw new Error(`${tool.name} does not test this kind of product.`);
    const permit = tool.safety === "permission" ? hasPermission(permissions, tool.permission ?? "attack") : undefined;
    if (tool.safety === "permission" && !permit) {
      const kind = PERMISSION_KINDS[tool.permission ?? "attack"].split(" (")[0].toLowerCase();
      throw new Error(
        permissions === undefined
          ? `${tool.name} needs the client's written permission for ${kind}. Create the project first, then the owner adds the permission on its page.`
          : `${tool.name} needs the client's written permission for ${kind}. The owner adds it on the project page.`,
      );
    }
    if (out.some((o) => o.id === tool.id)) continue;
    const options: Record<string, string> = {};
    for (const opt of tool.options ?? []) {
      const v = c.options?.[opt.id];
      if (opt.kind === "file") {
        // An upload's stored name (from POST /api/uploads), and the name the tester knows it by.
        // `accept` can list several types (".json,.csv"); the upload is valid if it matches any of them.
        const exts = (opt.accept ?? ".json").split(",").map((e) => e.trim().replace(/^\./, "")).filter((e) => /^[a-z0-9]+$/.test(e));
        const okUpload = exts.some((ext) => new RegExp(`^[0-9a-f-]{36}\\.${ext}$`).test(String(v)));
        if (v && !okUpload) throw new Error(`${tool.name}: upload the ${opt.label} again.`);
        if (!v && opt.required) throw new Error(`${tool.name}: upload the ${opt.label} first, or turn ${tool.name} off.`);
        if (v) {
          options[opt.id] = v;
          const name = c.options?.[`${opt.id}:name`];
          if (typeof name === "string") options[`${opt.id}:name`] = name.replace(/[^\w. ()-]/g, "_").slice(0, 200);
        }
        continue;
      }
      if (opt.kind === "text" && opt.required && !String(v ?? "").trim()) throw new Error(`${tool.name}: fill in ${opt.label}, or turn ${tool.name} off.`);
      if (v === undefined) continue;
      if (opt.kind === "text") {
        // Keep newlines and tabs (a multi-line option is one-value-per-line); strip other control chars. Normalise CRLF.
        const text = String(v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ").trim();
        if (text.length > (opt.maxLength ?? 500)) throw new Error(`${tool.name}: ${opt.label} is too long.`);
        if (text && opt.pattern && !new RegExp(opt.pattern).test(text)) throw new Error(`${tool.name}: ${opt.label} does not look right${opt.placeholder ? ` (like ${opt.placeholder})` : ""}.`);
        if (text) options[opt.id] = text;
        continue;
      }
      if (opt.kind === "toggles") {
        // A set of switched-on values, joined by commas; each must be one of the option's choices.
        const picked = v.split(",").map((s) => s.trim()).filter(Boolean);
        for (const p of picked) if (!opt.choices.some((ch) => ch.value === p)) throw new Error(`${tool.name}: "${p}" is not a choice for ${opt.label}.`);
        options[opt.id] = [...new Set(picked)].join(",");
        continue;
      }
      if (!opt.choices.some((ch) => ch.value === v)) throw new Error(`${tool.name}: "${v}" is not a choice for ${opt.label}.`);
      options[opt.id] = v;
    }
    if (permit && tool.limits) {
      const value = (id?: string) => Number(id ? (options[id] ?? tool.options?.find((o) => o.id === id)?.default) : NaN);
      if (value(tool.limits.users) > permit.maxUsers) throw new Error(`${tool.name}: the client allows at most ${permit.maxUsers} users at once.`);
      if (value(tool.limits.minutes) > permit.maxMinutes) throw new Error(`${tool.name}: the client allows tests of at most ${permit.maxMinutes} minutes.`);
    }
    out.push({ id: tool.id, ...(Object.keys(options).length ? { options } : {}) });
  }
  return out;
}

/**
 * The tools a test runs when the tester did not choose: every safe tool for the product that is
 * installed. DEFAULT_TOOLS=none in .env turns this off (the tool tabs still work).
 */
export async function defaultChoices(product: ProductType, connections: ConnectionKind[] = []): Promise<ToolChoice[]> {
  if (process.env.DEFAULT_TOOLS === "none") return [];
  const status = await toolStatus();
  return toolsFor(product)
    .filter((t) => onByDefault(t, product, { ready: status[t.id] === null, connections }))
    .map((t) => ({ id: t.id }));
}

/**
 * Round 11 (Lucky C-B2: "once the owner approves, they run on their own"): the load and attack tools
 * a permission unlocks, added to a test someone started by hand. Never in a scheduled test (the queue
 * leaves those out), never one that needs a file, a device, a connection or a manual start, and the
 * proof file and limits are still checked before each one runs.
 */
export function unlockedTools(product: ProductType, permissions: Permission[] | undefined, chosen: ToolChoice[], now = Date.now()): ToolChoice[] {
  return TOOLS.filter(
    (t) =>
      t.safety === "permission" &&
      t.products.includes(product) &&
      !t.manual &&
      !t.needsMac &&
      !t.needsDevice &&
      !t.needsConnection &&
      !(t.options ?? []).some((o) => o.required) &&
      Boolean(hasPermission(permissions, t.permission ?? "attack", now)) &&
      !chosen.some((c) => c.id === t.id),
  ).map((t) => ({ id: t.id }));
}

/**
 * The tools a test really runs (Lucky, December 2026): only those for the project's type; a check
 * that reads a client system only when the project has that connection, and then by itself, even
 * when the saved list does not name it (its connection's "checks" switch turns it off).
 */
export function fitChoices(product: ProductType, choices: ToolChoice[], connections: { kind: ConnectionKind; checks: boolean }[]): { choices: ToolChoice[]; dropped: string[] } {
  const kinds = connections.map((c) => c.kind);
  const dropped: string[] = [];
  const out: ToolChoice[] = [];
  for (const c of choices) {
    const t = toolById(c.id);
    if (!t) continue;
    if (!t.products.includes(product) || (t.needsConnection && !kinds.includes(t.needsConnection))) dropped.push(t.name);
    else out.push(c);
  }
  for (const c of connections.filter((x) => x.checks)) {
    for (const t of TOOLS.filter((x) => x.needsConnection === c.kind && onByDefault(x, product, { ready: true, connections: [c.kind] }))) {
      if (!out.some((x) => x.id === t.id)) out.push({ id: t.id });
    }
  }
  return { choices: out, dropped };
}

export interface ToolRunInput {
  product: ProductType;
  target: ProjectTarget;
  choices: ToolChoice[];
  /** Cookie header of the signed-in session, when the test signed in. */
  cookie?: string;
  /** Round 7: the signed-in browser state (cookies and local storage), proven in this run. */
  storageState?: unknown;
  /** Round 7: the project's other accounts (roles), for tools that check what each role can open. */
  roles?: RoleLogin[];
  /** Round 7: the test mailbox (Mailpit) address, for tools that read the emails a site sends. */
  mailUrl?: string;
  /** The project's saved login, for tools that use it (API keys for Schemathesis, a Git token for history). */
  login?: Login;
  /** Secrets to hide from every tool's findings and reports. */
  secrets: string[];
  artifactsDir: string;
  uploadsDir: string;
  workDir: string;
  signal: AbortSignal;
  log: (message: string) => void;
  /** The command line's local folder of code, or its local OpenAPI file, instead of the project's. */
  sourceDir?: string;
  specFile?: string;
  /** The client's permissions for load and attack tests (the project's). */
  permissions?: Permission[];
  /** The owner's module switches (Owner panel > Modules). */
  modules?: Record<string, boolean>;
  /** Mobile apps: the project's journeys for the test phone. */
  appJourneys?: AppJourney[];
  /** Round 9: the project's test plan. */
  testPlan?: import("../types.js").TestPlan;
  /** The project's client connections, decrypted for this run only (connection tools use them). */
  connections?: import("../connections/types.js").ResolvedConnection[];
  dataDir?: string;
}

/** Load and attack tests run one at a time on this server, so two never compete for it (or for the client's site). */
let heavyTurn: Promise<unknown> = Promise.resolve();

/**
 * The permission a load or attack tool runs under, checked again just before it starts: still
 * active, covering the pages it would use, and with the client's proof still on each host.
 */
async function permitForTool(tool: Tool, startUrl: string, urls: string[], input: ToolRunInput): Promise<{ ctx: NonNullable<ToolContext["permit"]>; stat: NonNullable<ToolStat["permit"]>; startUrl: string; urls: string[] } | string> {
  const permit = permitFor(input.permissions, tool.permission ?? "attack", [startUrl, ...urls]);
  if (typeof permit === "string") return permit;
  const p = permit.permission;
  const used = [...new Set(permit.urls.map((u) => new URL(u).host.toLowerCase()))];
  const checks = await Promise.all(used.map((h) => checkProof(h, p.token, input.signal)));
  const gone = checks.find((c) => !c.ok);
  if (gone) return `The client's proof is no longer on ${gone.host}, so the test did not run (${gone.error}).`;
  if (permit.outside.length) input.log(`${tool.name}: leaving out ${permit.outside.join(", ")}, which the permission does not cover`);
  const allowedStart = permit.urls.includes(startUrl) ? startUrl : permit.urls[0];
  return {
    ctx: { hosts: p.hosts, maxUsers: p.maxUsers, maxMinutes: p.maxMinutes, writes: p.writes },
    stat: { id: p.id, grantedBy: p.grantedBy, reference: p.reference, recordedBy: p.createdBy, until: p.until, hosts: p.hosts },
    startUrl: allowedStart,
    urls: permit.urls.filter((u) => u !== allowedStart),
  };
}

const host = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return "";
  }
};
const pathOf = (u: string) => {
  try {
    return new URL(u).pathname;
  } catch {
    return u;
  }
};
/** Case and a "v" before a version do not matter: "Django@v3.2.0" is "django@3.2.0". */
const norm = (s: string) => s.toLowerCase().replace(/@v(?=\d)/g, "@");
/** "/users/{id}" matches the end of "/v1/users/1". */
const endpointRe = (template: string) =>
  new RegExp(`${template.split(/\{[^}]+\}/).map((p) => p.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join("[^/]+")}/?$`);

/**
 * Folds a tool's finding into a finding already in the report for the same problem: the
 * platform's own (a missing header ZAP also reports on every page, a leaked key Gitleaks also
 * found), or an earlier tool's (the same vulnerable package from Trivy and OSV-Scanner). Without
 * this, one problem would be counted as two issues. Returns true when it was folded.
 */
function fold(f: ToolFinding, own: Finding[], byKey: Map<string, Finding>, toolName: string): boolean {
  const scope = f.sameScope ?? "site";
  const where = (o: Finding) => {
    if (scope === "file") return o.pageUrl === f.pageUrl && (!f.sameText || norm(`${o.title}\n${o.evidence ?? ""}`).includes(norm(f.sameText)));
    if (scope === "page") return o.pageUrl === f.pageUrl && (!f.sameText || `${o.title}\n${o.evidence ?? ""}`.includes(f.sameText));
    if (host(o.pageUrl) !== host(f.pageUrl)) return false;
    if (scope === "endpoint") return Boolean(f.sameText) && endpointRe(f.sameText!).test(pathOf(o.pageUrl));
    return !f.sameText || `${o.title}\n${o.evidence ?? ""}`.includes(f.sameText);
  };
  const match = (f.sameAs?.length ? own.find((o) => f.sameAs!.includes(o.rule) && where(o)) : undefined) ?? (f.key ? byKey.get(f.key) : undefined);
  if (!match) return false;
  const note = ` Also found by ${toolName}.`;
  if (!match.detail.includes(note)) match.detail += note;
  return true;
}

/** Hides secrets in a report file a tool wrote (Lighthouse copies request headers into its report). */
async function scrub(file: string, secrets: string[]): Promise<void> {
  if (!secrets.length) return;
  let text = await readFile(file, "utf8");
  for (const s of secrets) {
    for (const form of new Set([s, JSON.stringify(s).slice(1, -1), encodeURIComponent(s)])) text = text.split(form).join("[hidden]");
  }
  await writeFile(file, text);
}

/** The addresses tools work on: the pages the crawl opened, or the API's base address and endpoints. */
function startOf(result: ScanResult, product: ProductType, target: ProjectTarget): string {
  if (product === "api") {
    const base = target.url || result.pages[0]?.url || result.startUrl;
    try {
      return new URL(base).origin + "/";
    } catch {
      return base;
    }
  }
  return result.pages[0]?.url ?? result.startUrl;
}

/**
 * Runs the chosen tools one after another on what the engine just tested, and merges their
 * findings into the result: one report, one score. A tool that cannot run makes the run
 * incomplete (it is never counted as passed).
 */
export async function runTools(result: ScanResult, input: ToolRunInput): Promise<ScanResult> {
  const { signal, log } = input;
  // An API project without its own base address uses the one the engine took from the API file.
  const apiBase = result.scanned?.[1];
  const target =
    input.product === "api" && !input.target.url && apiBase && /^https?:\/\//.test(apiBase) ? { ...input.target, url: apiBase } : input.target;
  const startUrl = startOf(result, input.product, target);
  const urls = result.pages.map((p) => p.url).filter((u) => /^https?:/.test(u));
  const apiUrls = [...new Set(result.pages.flatMap((p) => p.apiCalls ?? []))].filter((u) => /^https?:/.test(u));
  const own = result.findings;
  const added: Finding[] = [];
  const byKey = new Map<string, Finding>();
  // Second opinions waiting for a finding with the same key from a later tool (key -> tool names).
  const seconds = new Map<string, string[]>();
  const stats: AgentStat[] = [];
  const tools: ToolStat[] = [];
  const secrets = input.secrets.filter((s) => s.length >= 6);
  // Code tools read the project's files from disk: the clone, or the uploaded zip unpacked once.
  const sourceDir =
    input.sourceDir ?? (input.choices.length ? await sourceDirFor(input.product, input.target, input.uploadsDir, input.workDir).catch(() => undefined) : undefined);
  const specFile = input.specFile ?? specFileFor(input.product, input.target, input.uploadsDir);
  // Tools write their own reports next to the run's screenshots; code and API runs have none yet.
  if (input.choices.length) await mkdir(input.artifactsDir, { recursive: true });

  for (const choice of input.choices) {
    const tool = toolById(choice.id);
    if (!tool) continue;
    signal.throwIfAborted();
    const started = Date.now();
    const stat: ToolStat = { id: tool.id, name: tool.name, status: "done", ms: 0, findings: 0 };
    let untested: string | undefined;
    let out: ToolOutput | undefined;
    const mod = tool.module ? MODULES.find((m) => m.id === tool.module) : undefined;
    const why = mod && !moduleOn(input.modules, mod.id) ? `Turn on "${mod.name}" in Owner panel > Modules to run it.` : await tool.ready().catch((e: Error) => e.message);
    if (why) untested = why;
    else {
      const options = Object.fromEntries((tool.options ?? []).map((o) => [o.id, choice.options?.[o.id] ?? o.default]));
      const notes: string[] = [];
      let place = { startUrl, urls, apiUrls };
      let permit: Awaited<ReturnType<typeof permitForTool>> | undefined;
      if (tool.safety === "permission") {
        permit = await permitForTool(tool, startUrl, urls, input);
        if (typeof permit === "string") untested = permit;
        else {
          // The API calls go only to hosts the permission covers, like the pages.
          const hosts = permit.ctx.hosts;
          place = { startUrl: permit.startUrl, urls: permit.urls, apiUrls: apiUrls.filter((u) => hosts.includes(new URL(u).host.toLowerCase())) };
          stat.permit = permit.stat;
          // A permission narrowed since the tool was chosen: run within it, and say so.
          for (const [id, max, unit] of [[tool.limits?.users, permit.ctx.maxUsers, "users"], [tool.limits?.minutes, permit.ctx.maxMinutes, "minutes"]] as const) {
            if (id && Number(options[id]) > max) {
              options[id] = String(max);
              notes.push(`Limited to ${max} ${unit} by the client's permission`);
            }
          }
        }
      }
      if (!untested) {
        log(`Tool: ${tool.name}`);
        const go = () => {
          signal.throwIfAborted();
          return tool.run({
            product: input.product,
            target,
            startUrl: place.startUrl,
            urls: place.urls,
            ...(place.apiUrls.length ? { apiUrls: place.apiUrls } : {}),
            ...(input.cookie && tool.signedIn === "uses-login" ? { cookie: input.cookie } : {}),
            ...(input.storageState && tool.signedIn === "uses-login" ? { storageState: input.storageState } : {}),
            ...(input.login && tool.signedIn === "uses-login" ? { login: input.login } : {}),
            ...(input.roles?.length && tool.signedIn === "uses-login" ? { roles: input.roles } : {}),
            ...(input.mailUrl ? { mailUrl: input.mailUrl } : {}),
            ...(sourceDir ? { sourceDir } : {}),
            ...(specFile ? { specFile } : {}),
            ...(permit && typeof permit !== "string" ? { permit: permit.ctx } : {}),
            ownedDomains: provenDomains(input.permissions),
            uploadsDir: input.uploadsDir,
            ...(input.modules ? { modules: input.modules } : {}),
            ...(result.app ? { app: result.app } : {}),
            ...(input.appJourneys ? { appJourneys: input.appJourneys } : {}),
            ...(input.testPlan ? { testPlan: input.testPlan } : {}),
            ...(tool.needsConnection && input.connections ? { connections: input.connections, dataDir: input.dataDir } : {}),
            options,
            outDir: input.artifactsDir,
            workDir: input.workDir,
            signal,
            log,
          });
        };
        try {
          if (tool.safety === "permission") {
            const mine = heavyTurn.then(go);
            heavyTurn = mine.catch(() => {});
            out = await mine;
          } else out = await go();
          if (out && notes.length) out = { ...out, summary: [...notes, ...(out.summary ?? [])] };
        } catch (err) {
          if (signal.aborted) throw signal.reason;
          // Round 10 (Lucky: "If it crashes, show 'Could not test' with the reason").
          const msg = (err as Error).message.split("\n")[0].slice(0, 400);
          untested = /^(Not applicable|Could not test|Not run|Turn on)\b/i.test(msg) || classifyReason(msg) !== "could-not-test" ? msg : `Could not test: ${msg}`;
        }
      }
    }
    stat.ms = Date.now() - started;
    if (out) {
      out = redact(out, secrets);
      for (const r of out.reports ?? []) await scrub(path.join(input.artifactsDir, r.file), secrets).catch(() => {});
      let merged = 0;
      for (const f of out.findings) {
        // Round 8: cookie findings about Cloudflare's own cookies (__cf_bm...) are not the site's.
        if (onlyInfraCookies(f) || onlyDemoFiles(f, startUrl)) {
          merged++;
          continue;
        }
        if (f.confirmOnly) {
          // Only ever a second opinion: folded into the same problem from another tool, or kept
          // until a later tool reports it. Never a finding of its own.
          if (!(f.key && fold({ ...f, sameAs: undefined }, own, byKey, tool.name)) && f.key) seconds.set(f.key, [...(seconds.get(f.key) ?? []), tool.name]);
          merged++;
          continue;
        }
        if (fold(f, own, byKey, tool.name)) {
          merged++;
          continue;
        }
        const { sameAs: _s, sameScope: _sc, sameText: _t, key, confirmOnly: _c, ...rest } = f;
        const made = finding({ ...rest, agent: `tool.${tool.id}` });
        for (const name of (key && seconds.get(key)) || []) made.detail += ` Also found by ${name}.`;
        added.push(made);
        if (key) byKey.set(key, made);
      }
      Object.assign(stat, {
        findings: out.findings.length - merged,
        ...(merged ? { merged } : {}),
        ...(out.summary?.length ? { summary: out.summary } : {}),
        ...(out.reports?.length ? { reports: out.reports } : {}),
        ...(out.images?.length ? { images: out.images } : {}),
        ...(out.tested ? { tested: out.tested } : {}),
        ...(out.checked ? { checked: out.checked } : {}),
        ...(out.table ? { table: out.table } : {}),
        ...(out.types?.length ? { types: out.types } : {}),
        ...(out.tasks?.length ? { tasks: out.tasks } : {}),
      });
      log(`${tool.name}: ${stat.findings} findings${merged ? `, ${merged} already found by the platform's checks` : ""}`);
    } else {
      stat.status = "untested";
      stat.untested = untested;
      log(`${tool.name} could not run: ${untested}`);
    }
    tools.push(stat);
    stats.push({
      id: `tool.${tool.id}`,
      name: tool.name,
      category: tool.category,
      findings: stat.findings,
      ms: stat.ms,
      errors: untested ? 1 : 0,
      runs: 1,
      ...(untested ? { untested } : {}),
    });
  }

  // The categories the engine scored stay the same (no search checks for a CRM, for example), plus
  // those of tools that bring their own (Apple's accessibility audit for an iOS app).
  const ownCategories = input.choices.map((c) => toolById(c.id)).filter((t): t is Tool => Boolean(t?.ownCategory)).map((t) => t.category);
  const categories = [...new Set([...Object.keys(result.scores), ...Object.keys(result.notTested ?? {}), ...ownCategories])] as Category[];
  const findings = [...own, ...added.filter((f) => categories.includes(f.category))];
  // Round 12 (Lucky 5): the tools' search advice (Lighthouse SEO...) follows the site's purpose too.
  if (result.purpose) applyPurpose(findings, result.purpose.kind, new Set(result.pages.filter((p) => p.noindex).map((p) => variantKey(p.url))));
  // Round 6: the AI tester's High and Critical need a second, different method too; what it could not
  // do or confirm goes to "Needs manual check" with the scan's own items.
  gateSevere(findings, (f) => f.agent === "tool.ai-tester");
  const manual = [...(result.manual ?? []), ...splitManual(findings)];
  const agentStats = [...(result.agentStats ?? []), ...stats];
  const { notTested, incomplete, ...score } = scoreFindings(findings, result.pages.length, categories, agentStats, { pages: result.pages, purpose: result.purpose?.kind });
  const { notTested: _n, incomplete: _i, cap: _c, manual: _m, ...rest } = result;
  return {
    ...rest,
    findings,
    ...(manual.length ? { manual } : {}),
    ...score,
    ...(notTested ? { notTested } : {}),
    // Round 7: a failed sign-in keeps the score partial, whatever the tools did.
    ...(incomplete || (result.signIn && !result.signIn.ok)
      ? { incomplete: [...(result.signIn && !result.signIn.ok ? [`Sign-in failed: signed-in checks not run. ${result.signIn.error ?? ""}`.trim()] : []), ...(incomplete ?? [])] }
      : {}),
    agentStats,
    tools,
    finishedAt: new Date().toISOString(),
  };
}
