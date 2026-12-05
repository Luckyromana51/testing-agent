import type { Preset } from "./control.js";
import { RumStore } from "./rum.js";
import type { AppDevice } from "./mobile/devices.js";
import { HookStore } from "./app/hooks.js";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HelperStore } from "./helpers.js";
import { ManualStore } from "./manual.js";
import type { Issue, Project, Role, Run, User } from "./types.js";
import { siteHost, snapshotOf, type SiteSnapshot } from "./history.js";
import { Vault } from "./vault.js";
import { WatchStore } from "./watch.js";
import { ConnectionStore } from "./connections/store.js";

/**
 * SQLite storage (built into Node 22, no native build step). Each row keeps its object as JSON,
 * plus the columns we filter on. Swap for PostgreSQL when runners move to separate machines.
 */
export function openDatabase(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "runs.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, url TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS issues (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, fingerprint TEXT NOT NULL, key TEXT NOT NULL,
      status TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS issues_project ON issues (project_id);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, role TEXT NOT NULL,
      password_hash TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS site_history (
      run_id TEXT PRIMARY KEY, host TEXT NOT NULL, product TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS site_history_host ON site_history (host, created_at);
  `);
  // Databases from the first version have no project column on runs.
  const cols = db.prepare("PRAGMA table_info(runs)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "project_id")) db.exec("ALTER TABLE runs ADD COLUMN project_id TEXT");
  return db;
}

export class RunStore {
  constructor(private db: DatabaseSync) {
    // Runs that were mid-flight when the server stopped will never finish.
    const rows = this.db.prepare("SELECT data FROM runs WHERE status IN ('running', 'queued')").all() as { data: string }[];
    for (const r of rows) {
      const run = JSON.parse(r.data) as Run;
      this.save({ ...run, status: "failed", error: "Server restarted before the scan finished." });
    }
    // Finished tests from before the site history existed get their snapshot once.
    const missing = this.db
      .prepare("SELECT data FROM runs WHERE status = 'done' AND id NOT IN (SELECT run_id FROM site_history)")
      .all() as { data: string }[];
    for (const r of missing) this.keepSnapshot(JSON.parse(r.data) as Run);
  }

  /** The bugs of a finished test, kept for the site's history even after the test or project is deleted. */
  private keepSnapshot(run: Run): void {
    if (run.status !== "done" || !run.result) return;
    const snap = snapshotOf(run);
    if (!snap) return;
    this.db
      .prepare("INSERT INTO site_history (run_id, host, product, created_at, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT(run_id) DO UPDATE SET data = excluded.data")
      .run(snap.runId, snap.host, snap.product, snap.at, JSON.stringify(snap));
  }

  save(run: Run): void {
    this.db
      .prepare(
        `INSERT INTO runs (id, url, status, created_at, project_id, data) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, project_id = excluded.project_id, data = excluded.data`,
      )
      .run(run.id, run.url, run.status, run.createdAt, run.projectId ?? null, JSON.stringify(run));
    if (run.status === "done" && run.result) this.keepSnapshot(run);
  }

  get(id: string): Run | undefined {
    const row = this.db.prepare("SELECT data FROM runs WHERE id = ?").get(id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as Run) : undefined;
  }

  list(limit = 50, projectId?: string): Run[] {
    const rows = (
      projectId
        ? this.db.prepare("SELECT data FROM runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?").all(projectId, limit)
        : this.db.prepare("SELECT data FROM runs ORDER BY created_at DESC LIMIT ?").all(limit)
    ) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as Run);
  }

  /** Earlier finished tests of the same site (any project), newest first, to compare bugs across tests. */
  earlierOfSite(run: Run, limit = 5): Run[] {
    let host: string;
    try {
      host = new URL(run.result?.startUrl ?? run.url).hostname.replace(/^www\./, "");
    } catch {
      return [];
    }
    const rows = this.db
      .prepare("SELECT data FROM runs WHERE status = 'done' AND created_at < ? AND id != ? AND url LIKE ? ORDER BY created_at DESC LIMIT 40")
      .all(run.createdAt, run.id, `%${host}%`) as { data: string }[];
    const out: Run[] = [];
    for (const r of rows) {
      const x = JSON.parse(r.data) as Run;
      try {
        if (x.result && new URL(x.result.startUrl ?? x.url).hostname.replace(/^www\./, "") === host && (x.product ?? "website") === (run.product ?? "website")) out.push(x);
      } catch {
        /* not a web address */
      }
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * The bug snapshots of earlier finished tests of the same site, newest first: tests still in the
   * database are read with today's grouping, and deleted ones (a deleted project) from their kept snapshot.
   */
  siteHistory(run: Run, limit = 5): SiteSnapshot[] {
    const host = siteHost(run.result?.startUrl ?? run.url);
    if (!host) return [];
    const live = new Map(this.earlierOfSite(run, limit).map((r) => [r.id, snapshotOf(r)!] as const));
    const rows = this.db
      .prepare("SELECT data FROM site_history WHERE host = ? AND product = ? AND created_at < ? AND run_id != ? ORDER BY created_at DESC LIMIT ?")
      .all(host, run.product ?? "website", run.createdAt, run.id, limit + live.size) as { data: string }[];
    const kept = rows.map((r) => JSON.parse(r.data) as SiteSnapshot).filter((s) => !live.has(s.runId));
    return [...live.values(), ...kept].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
  }

  /** Round 7: snapshots of the other sites of a domain (team.example.com for example.com), newest first. */
  domainHistory(domain: string, notHost: string, sinceIso: string, limit = 20): SiteSnapshot[] {
    const rows = this.db
      .prepare("SELECT data FROM site_history WHERE (host = ? OR host LIKE ?) AND host != ? AND created_at >= ? ORDER BY created_at DESC LIMIT ?")
      .all(domain, `%.${domain}`, notHost, sinceIso, limit) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as SiteSnapshot);
  }

  withoutProject(): Run[] {
    const rows = this.db.prepare("SELECT data FROM runs WHERE project_id IS NULL").all() as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as Run);
  }

  count(sinceIso?: string): number {
    const row = (
      sinceIso
        ? this.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE created_at >= ?").get(sinceIso)
        : this.db.prepare("SELECT COUNT(*) AS n FROM runs").get()
    ) as { n: number };
    return row.n;
  }

  delete(id: string): void {
    this.db.prepare("DELETE FROM runs WHERE id = ?").run(id);
  }

  deleteForProject(projectId: string): string[] {
    const ids = (this.db.prepare("SELECT id FROM runs WHERE project_id = ?").all(projectId) as { id: string }[]).map((r) => r.id);
    this.db.prepare("DELETE FROM runs WHERE project_id = ?").run(projectId);
    return ids;
  }
}

export class ProjectStore {
  constructor(private db: DatabaseSync) {}

  save(p: Project): void {
    this.db
      .prepare("INSERT INTO projects (id, created_at, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data")
      .run(p.id, p.createdAt, JSON.stringify(p));
  }

  get(id: string): Project | undefined {
    const row = this.db.prepare("SELECT data FROM projects WHERE id = ?").get(id) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as Project) : undefined;
  }

  list(): Project[] {
    const rows = this.db.prepare("SELECT data FROM projects ORDER BY created_at DESC").all() as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as Project);
  }

  delete(id: string): void {
    this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  }
}

export class IssueStore {
  constructor(private db: DatabaseSync) {}

  save(i: Issue): void {
    this.db
      .prepare(
        `INSERT INTO issues (id, project_id, fingerprint, key, status, updated_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, data = excluded.data`,
      )
      .run(i.id, i.projectId, i.fingerprint, i.key, i.status, i.updatedAt, JSON.stringify(i));
  }

  get(idOrKey: string): Issue | undefined {
    const row = this.db.prepare("SELECT data FROM issues WHERE id = ? OR key = ?").get(idOrKey, idOrKey) as
      | { data: string }
      | undefined;
    return row ? (JSON.parse(row.data) as Issue) : undefined;
  }

  list(projectId?: string): Issue[] {
    const rows = (
      projectId
        ? this.db.prepare("SELECT data FROM issues WHERE project_id = ? ORDER BY updated_at DESC").all(projectId)
        : this.db.prepare("SELECT data FROM issues ORDER BY updated_at DESC LIMIT 2000").all()
    ) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as Issue);
  }

  deleteForProject(projectId: string): void {
    this.db.prepare("DELETE FROM issues WHERE project_id = ?").run(projectId);
  }
}

/** Small JSON settings the owner controls from the panel. */
export interface Settings {
  /** Agent on/off choices. Agents not listed use their default. */
  agents: Record<string, boolean>;
  defaultMaxPages: number;
  /** Turns the Claude summary off even when an API key is set. */
  aiSummary: boolean;
  /** Pages a web test opens at the same time (1 to 16). Unset: PARALLEL_PAGES, or 4. */
  parallelPages?: number;
  /** Tests (projects) run at the same time (1 to 8). Unset: SCAN_CONCURRENCY, or 2. */
  parallelProjects?: number;
  /** Optional modules on/off (see src/modules.ts). Unset: each module's default. */
  modules?: Record<string, boolean>;
  /** Test phones the owner added (Owner panel > Test phones); the built-in emulator comes from .env. */
  devices?: AppDevice[];
  /** Master control presets the testers saved (the built-in ones are in src/control.ts). */
  presets?: Preset[];
}

const DEFAULT_SETTINGS: Settings = { agents: {}, defaultMaxPages: 20, aiSummary: true };

export class SettingsStore {
  constructor(private db: DatabaseSync) {}

  get(): Settings {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'settings'").get() as { value: string } | undefined;
    return { ...DEFAULT_SETTINGS, ...(row ? (JSON.parse(row.value) as Partial<Settings>) : {}) };
  }

  update(patch: Partial<Settings>): Settings {
    const next = { ...this.get(), ...patch };
    this.db
      .prepare("INSERT INTO settings (key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(next));
    return next;
  }
}

export class UserStore {
  constructor(private db: DatabaseSync) {}

  count(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  }

  create(u: User, passwordHash: string): void {
    this.db
      .prepare("INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(u.id, u.email.toLowerCase(), u.name, u.role, passwordHash, u.createdAt);
  }

  byEmail(email: string): (User & { passwordHash: string }) | undefined {
    const row = this.db.prepare("SELECT * FROM users WHERE email = ?").get(email.toLowerCase()) as Record<string, string> | undefined;
    return row ? { ...toUser(row), passwordHash: row.password_hash } : undefined;
  }

  get(id: string): User | undefined {
    const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Record<string, string> | undefined;
    return row ? toUser(row) : undefined;
  }

  list(): User[] {
    return (this.db.prepare("SELECT * FROM users ORDER BY created_at").all() as Record<string, string>[]).map(toUser);
  }

  setPassword(id: string, passwordHash: string): void {
    this.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, id);
  }

  delete(id: string): void {
    this.db.prepare("DELETE FROM users WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
  }

  createSession(tokenHash: string, userId: string, expiresAt: string): void {
    this.db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(tokenHash, userId, expiresAt);
  }

  sessionUser(tokenHash: string): User | undefined {
    const row = this.db.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?").get(tokenHash) as
      | { user_id: string; expires_at: string }
      | undefined;
    if (!row) return undefined;
    if (row.expires_at < new Date().toISOString()) {
      this.deleteSession(tokenHash);
      return undefined;
    }
    return this.get(row.user_id);
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }
}

function toUser(row: Record<string, string>): User {
  return { id: row.id, email: row.email, name: row.name, role: row.role as Role, createdAt: row.created_at };
}

export interface Stores {
  runs: RunStore;
  projects: ProjectStore;
  issues: IssueStore;
  settings: SettingsStore;
  users: UserStore;
  /** Encrypted client logins for logged-in testing. */
  vault: Vault;
  /** Paired Mac helpers (their tokens are kept hashed). */
  helpers: HelperStore;
  /** Uptime checks, incidents and certificates of watched projects. */
  watch: WatchStore;
  /** Webhook inboxes of projects. */
  hooks: HookStore;
  /** Real visitors' speed numbers, from the in-house snippet. */
  rum: RumStore;
  /** Manual test rounds (checklists worked through by hand). */
  manual: ManualStore;
  /** Client connections (SSH, Hostinger, MCP), secrets sealed with the vault's key. */
  connections: ConnectionStore;
}

export function openStores(dataDir: string): Stores {
  const db = openDatabase(dataDir);
  const vault = new Vault(db, dataDir);
  return {
    runs: new RunStore(db),
    projects: new ProjectStore(db),
    issues: new IssueStore(db),
    settings: new SettingsStore(db),
    users: new UserStore(db),
    vault,
    helpers: new HelperStore(db),
    watch: new WatchStore(db),
    hooks: new HookStore(db),
    rum: new RumStore(db),
    manual: new ManualStore(db),
    connections: new ConnectionStore(db, vault),
  };
}
