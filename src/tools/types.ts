import type { ConnectionKind, ResolvedConnection } from "../connections/types.js";
import type { ModuleId } from "../modules.js";
import type { PermissionKind } from "../permission.js";
import type { AppJourney, AppSummary, Category, Finding, Login, ProductType, ProjectTarget, RoleLogin, TestPlan } from "../types.js";

/** Safe tools behave like a normal visitor. Permission tools load or attack a site, only with the client's written permission. */
export type ToolSafety = "safe" | "permission";

export interface ToolOption {
  id: string;
  label: string;
  /**
   * "choice" (the default) picks one from choices; "file" is a file the tester uploads (a Postman
   * collection); "toggles" is a set of checkboxes, each of `choices` on or off, stored as the chosen
   * values joined by commas (so the attack agent's families can each be switched on or off).
   * "text" is a line the tester types (the chatbot's address); choices is then empty.
   */
  kind?: "choice" | "file" | "toggles" | "text";
  /** For text: what it must look like (checked when the test is started), and a sample shown in the empty box. */
  pattern?: string;
  placeholder?: string;
  /** For text: the most characters it takes (500 when not set). */
  maxLength?: number;
  /** For text: a multi-line box (one value per line), e.g. keywords or scenarios. Newlines are kept. */
  multiline?: boolean;
  /** For a file: the file types the upload takes, e.g. ".json". */
  accept?: string;
  /** For a file: the tool cannot run without it. */
  required?: boolean;
  /** One line under the option. */
  hint?: string;
  choices: { value: string; label: string }[];
  default: string;
}

/** What a tool is, for the tabs on the new-test page. */
export interface ToolInfo {
  id: string;
  name: string;
  /** Who makes it, e.g. "Google" or "OWASP". */
  maker: string;
  /** One or two lines on what it checks. */
  description: string;
  /** What it adds to the platform's own checks, as short lines. */
  checks: string[];
  products: ProductType[];
  /**
   * The project types it is switched on for by default (Lucky, December 2026). Not set: every type in
   * products, unless it is manual. For the other types in products it can still be switched on by hand.
   */
  defaultFor?: ProductType[];
  /** The score category its findings count towards. */
  category: Category;
  safety: ToolSafety;
  /** For a permission tool: which kind of permission it needs. */
  permission?: PermissionKind;
  /** For a permission tool: the option that sets how many users it simulates, and how many minutes it runs, checked against the permission. */
  limits?: { users?: string; minutes?: string };
  /** Roughly how long it takes, e.g. "about 1 minute". */
  takes: string;
  licence: string;
  homepage: string;
  /** How it treats a saved login: tests the signed-in pages too, or only what a visitor sees. */
  signedIn: "uses-login" | "public";
  options?: ToolOption[];
  /**
   * Runs on GLV's Mac helper (Safari, VoiceOver, the iOS Simulator): ready only while a paired Mac is
   * connected, so its status is checked on every request, and it is never switched on by default.
   */
  needsMac?: boolean;
  /** Runs on a test phone (Owner panel > Test phones): checked on every request, never on by default. */
  needsDevice?: boolean;
  /**
   * Its category is scored even when the engine does not score it (Apple's accessibility audit for an
   * iOS app). When it cannot run, the category shows as not tested rather than as a free 100.
   */
  ownCategory?: boolean;
  /** Runs only when this optional module is on (Owner panel > Modules). */
  module?: ModuleId;
  /**
   * Started by hand only, never part of a default test: it runs the client's own code (mutation
   * testing runs their test suite) or takes long. The tester switches it on in its tab.
   */
  manual?: boolean;
  /** Reads a client system through the project's saved connection (Connections tab); never on by default. */
  needsConnection?: ConnectionKind;
}

/** A tool the tester turned on for a project, with its options. */
export interface ToolChoice {
  id: string;
  options?: Record<string, string>;
}

/** Everything a tool gets for one run. */
export interface ToolContext {
  product: ProductType;
  target: ProjectTarget;
  /** The address the engine tested (after redirects). */
  startUrl: string;
  /** The pages the platform's crawl opened (web), or the API's endpoint addresses. */
  urls: string[];
  /** Web: the site's own API calls with parameters that those pages made (fetch / XHR, GET), within the permission for attack tools. */
  apiUrls?: string[];
  /** Cookie header of the signed-in session, for tools that test signed-in pages. */
  cookie?: string;
  /** Round 7: the signed-in browser state (Playwright storageState), proven in this run. */
  storageState?: unknown;
  /** Round 7: the project's other accounts (roles), decrypted for this run. */
  roles?: RoleLogin[];
  /** Round 7: the test mailbox (Mailpit) address, when the test mailbox module is on. */
  mailUrl?: string;
  /** The project's saved login (API key or Git token), decrypted for this run, for tools that use it. */
  login?: Login;
  /** Code tests: the project's files on disk (the clone, or the unpacked zip). */
  sourceDir?: string;
  /** API tests: the uploaded OpenAPI file on disk (else target.specUrl). */
  specFile?: string;
  /** Where uploaded files are kept (a tool's own upload, such as a Postman collection). */
  uploadsDir: string;
  options: Record<string, string>;
  /** Where the tool's own report files go (served with the run's evidence). */
  outDir: string;
  /** Scratch space, removed after the run. */
  workDir: string;
  signal: AbortSignal;
  log: (message: string) => void;
  /** For a permission tool: the limits of the client's permission it runs under. */
  permit?: { hosts: string[]; maxUsers: number; maxMinutes: number; writes: boolean };
  /** Round 11: domains the client has proved they own (proof file or DNS record), for the subdomain search. */
  ownedDomains?: string[];
  /** The owner's module switches. */
  modules?: Record<string, boolean>;
  /** Mobile apps: what the engine found the app is made of (its id, SDKs, servers). */
  app?: AppSummary;
  /** Mobile apps: the project's journeys for the test phone. */
  appJourneys?: AppJourney[];
  /** Round 9: the project's test plan (journeys and risks become goals, requirements become tasks). */
  testPlan?: TestPlan;
  /** The project's client connections (SSH, Hostinger, MCP), secrets decrypted for this run only. */
  connections?: ResolvedConnection[];
  /** The server's data folder (where an SSH connection keeps the server key it learned). */
  dataDir?: string;
}

export interface ToolReport {
  /** File name in the run's artifacts folder. */
  file: string;
  label: string;
}

/**
 * A finding from a tool. sameAs names the platform's own rules for the same problem: when a
 * platform check already found it on the same site, the tool's copy is folded into that finding
 * instead of being counted twice.
 */
export type ToolFinding = Omit<Finding, "id" | "agent"> & {
  sameAs?: string[];
  /**
   * Where the platform's finding must be: on the same site (the default), on the same page, in the
   * same file (code), or on the same API endpoint (sameText then holds its path, such as "/users/{id}").
   */
  sameScope?: "site" | "page" | "file" | "endpoint";
  /** Text the platform's finding must also hold, such as "lodash@4.17.15" or "line 12:". */
  sameText?: string;
  /**
   * Names the problem across tools, such as "pkg:lodash@4.17.15": when an earlier tool in the same
   * run reported the same key, this copy is folded into that finding.
   */
  key?: string;
  /**
   * A low-confidence hit kept only as a second opinion: it is never a finding on its own, but when
   * another tool in the same run reports the same key, that finding says "Also found by" this tool
   * (practice run: ZAP rated Juice Shop's search SQL injection "Low" confidence, GLV probes proved it).
   */
  confirmOnly?: boolean;
};

/** A picture a tool took (Safari on an iPhone, an app screen), shown in the report. */
export interface ToolImage {
  /** File name in the run's artifacts folder. */
  file: string;
  label: string;
}

export interface ToolOutput {
  findings: ToolFinding[];
  images?: ToolImage[];
  /** Short result lines shown in the tool's section, e.g. "Performance 72". */
  summary?: string[];
  reports?: ToolReport[];
  /** What was tested, e.g. "Checked 12 pages". */
  tested?: string;
  /**
   * The pages this tool really looked at, when it checks only some of them (the first 20, the start
   * page). Its issues on other pages are then not called fixed just because it did not look there.
   */
  checked?: string[];
  /** A small table for the report, such as a load test's steps. */
  table?: ToolTable;
  /** What it proves for testing types of the handbook, with the log that backs each "Passed". */
  types?: TypeProof[];
  /** The tasks it did, step by step, for the main report (the AI tester's tasks). */
  tasks?: ToolTask[];
}

/**
 * A tool's result for one testing type of the handbook (Lucky, December 2026): "Passed" only with
 * a log of what was done (which tasks, how many steps, what was checked, pictures), and "Not
 * applicable" when the site has nothing for it (no file conversion on a company site).
 */
export interface TypeProof {
  /** The testing type, by its handbook name ("File conversion output checks"). */
  type: string;
  /** Round 8: "partial" when some of its tasks could not be done; "manual" when it needs a person to check (no real steps, or rules only). */
  status: "passes" | "fails" | "partial" | "manual" | "not-applicable" | "not-run" | "off";
  /** The log in one or two lines: tasks, steps and what was checked; or why it does not apply. */
  proof: string;
  /** Step pictures that back it. */
  shots?: string[];
}

/** One task a tool did, as the main report lists it. */
export interface ToolTask {
  title: string;
  status: "passed" | "failed" | "blocked" | "skipped";
  /** Round 8: for a blocked task, whether the report says "Needs manual check" (rather than "Could not test"), as the bug list does. */
  manual?: boolean;
  /** Round 12 (Lucky: "a tool crash shows 'failed' on its picture"): our own program error, shown as "Could not test (tool error)". */
  toolError?: boolean;
  /** Steps done. */
  steps: number;
  /** What was checked, or why it could not be. */
  checked: string;
  /** The last step's picture. */
  screenshot?: string;
  /** Round 9: the kind of task (contact-submit, crm-bulk...), for the release summary's main journeys. */
  kind?: string;
}

export interface ToolTable {
  title: string;
  columns: string[];
  rows: string[][];
}

export interface Tool extends ToolInfo {
  /** Null when the tool is installed and ready, else why it cannot run on this server. */
  ready(): Promise<string | null>;
  run(ctx: ToolContext): Promise<ToolOutput>;
}

/** What the report shows for each tool that was part of a run. */
export interface ToolStat {
  id: string;
  name: string;
  status: "done" | "untested";
  ms: number;
  findings: number;
  /** Why it could not run or finish (the run is marked incomplete). */
  untested?: string;
  summary?: string[];
  reports?: ToolReport[];
  images?: ToolImage[];
  tested?: string;
  /** The pages it really looked at, when it checks only some (see ToolOutput.checked). */
  checked?: string[];
  /** Findings dropped because a platform check already reported the same problem. */
  merged?: number;
  table?: ToolTable;
  types?: TypeProof[];
  tasks?: ToolTask[];
  /** For a load or attack test: the client's permission it ran under. */
  permit?: { id: string; grantedBy: string; reference: string; recordedBy: string; until: string; hosts: string[] };
}
