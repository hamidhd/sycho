import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

export interface StoredAuthUser {
  id: string;
  username: string;
  name: string;
  role: 'admin' | 'evaluator';
  dept: string;
  personnelId: string;
  nationalCode: string;
  passwordHash: string; // scrypt: salt:hash
  createdAt: number;
}

export interface StoredWorkspace {
  id: string;
  org: string;
  examiner: string;
  ownerId: string;
  ownerEmail: string;
  allowedEmails: string[];
}

export interface StoredPerson {
  id: string;
  workspaceId: string;
  ownerId: string;
  allowedEmails: string[];
  name: string;
  code: string;
  kind: 'candidate' | 'employee';
  dept: string;
  job: string;
  age: string;
  consent: boolean;
  created: number;
  createdByUid: string;
  createdByEmail: string;
}

export interface StoredResult {
  id: string;
  workspaceId: string;
  personId: string;
  ownerId: string;
  allowedEmails: string[];
  testId: string;
  date: number;
  computerLabel: string;
  recordedByUid: string;
  recordedByEmail: string;
  examiner: string;
  answers?: number[];
  taskMetrics?: Record<string, unknown>;
  dims: unknown[];
  flags: unknown[];
}

export interface SessionUser {
  id: string;
  personnelId: string;
  name: string;
  nationalCode: string;
  mobile: string;
  dept: string;
  hireDate: string;
  role: 'admin' | 'evaluator' | 'employee';
  username?: string;
  hasResultAccess: boolean;
  isEnvAdmin?: boolean;
}

export interface ActiveSession {
  tokenHash: string;
  user: SessionUser;
  expiresAt: number;
}

interface LegacyJsonStore {
  users?: StoredAuthUser[];
  workspaces?: StoredWorkspace[];
  people?: StoredPerson[];
  results?: StoredResult[];
}

export const VALID_TEST_IDS = new Set([
  'riasec',
  'ipip',
  'dass',
  'safety',
  'integrity',
  'burnout',
  'fatigue',
  'reaction',
  'stroop',
  'digits',
  'trail',
]);

export function makeSafeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function cleanStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function defaultWorkspace(): StoredWorkspace {
  return {
    id: 'ws_internal_default',
    org: 'سازمان من — واحد ارزیابی و منابع انسانی',
    examiner: 'واحد ایمنی و بهداشت (HSE) / منابع انسانی',
    ownerId: 'internal_admin',
    ownerEmail: 'admin@internal.local',
    allowedEmails: ['admin@internal.local'],
  };
}

function parseJsonArray<T>(raw: unknown, fallback: T[] = []): T[] {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function parseJsonObject(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export class CentralDatabase {
  private db: DatabaseSync;
  public readonly dbPath: string;
  public readonly dataDir: string;

  constructor(dataDir: string, explicitDbPath?: string) {
    this.dataDir = dataDir;
    this.dbPath = explicitDbPath
      ? path.resolve(explicitDbPath)
      : path.join(dataDir, 'ravansanj.db');

    const parentDir = path.dirname(this.dbPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    }

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);

    this.initSchema();
    this.migrateLegacyJsonIfNeeded();
    this.ensureDefaultWorkspace();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin', 'evaluator')),
        dept TEXT NOT NULL DEFAULT '',
        personnel_id TEXT NOT NULL DEFAULT '',
        national_code TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        org TEXT NOT NULL,
        examiner TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        owner_email TEXT NOT NULL,
        allowed_emails_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS people (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        allowed_emails_json TEXT NOT NULL DEFAULT '[]',
        name TEXT NOT NULL,
        code TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL CHECK(kind IN ('candidate', 'employee')),
        dept TEXT NOT NULL DEFAULT '',
        job TEXT NOT NULL DEFAULT '',
        age TEXT NOT NULL DEFAULT '',
        consent INTEGER NOT NULL DEFAULT 1,
        created INTEGER NOT NULL,
        created_by_uid TEXT NOT NULL DEFAULT '',
        created_by_email TEXT NOT NULL DEFAULT '',
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_people_ws_created ON people(workspace_id, created DESC);
      CREATE INDEX IF NOT EXISTS idx_people_ws_code ON people(workspace_id, code);

      CREATE TABLE IF NOT EXISTS results (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        person_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        allowed_emails_json TEXT NOT NULL DEFAULT '[]',
        test_id TEXT NOT NULL,
        date INTEGER NOT NULL,
        computer_label TEXT NOT NULL DEFAULT '',
        recorded_by_uid TEXT NOT NULL DEFAULT '',
        recorded_by_email TEXT NOT NULL DEFAULT '',
        examiner TEXT NOT NULL DEFAULT '',
        answers_json TEXT,
        task_metrics_json TEXT,
        dims_json TEXT NOT NULL,
        flags_json TEXT NOT NULL DEFAULT '[]',
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_results_ws_date ON results(workspace_id, date DESC);
      CREATE INDEX IF NOT EXISTS idx_results_person ON results(person_id);

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        user_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    `);
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  private migrateLegacyJsonIfNeeded() {
    const legacyPath = path.join(this.dataDir, 'ravansanj-data.json');
    if (!fs.existsSync(legacyPath)) return;

    const wsCountRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM workspaces')
      .get() as { cnt: number };
    const usrCountRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM users')
      .get() as { cnt: number };
    const pplCountRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM people')
      .get() as { cnt: number };

    if (wsCountRow.cnt > 0 || usrCountRow.cnt > 0 || pplCountRow.cnt > 0) {
      return;
    }

    try {
      const raw = fs.readFileSync(legacyPath, 'utf8');
      const parsed = JSON.parse(raw) as LegacyJsonStore;

      const users = Array.isArray(parsed.users) ? parsed.users : [];
      const workspaces =
        Array.isArray(parsed.workspaces) && parsed.workspaces.length > 0
          ? parsed.workspaces
          : [defaultWorkspace()];
      const people = Array.isArray(parsed.people) ? parsed.people : [];
      const results = Array.isArray(parsed.results) ? parsed.results : [];

      this.runInTransaction(() => {
        const insertUser = this.db.prepare(`
          INSERT OR IGNORE INTO users
            (id, username, name, role, dept, personnel_id, national_code, password_hash, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const u of users) {
          if (!u?.id || !u?.username || !u?.passwordHash) continue;
          insertUser.run(
            u.id,
            u.username,
            u.name || u.username,
            u.role === 'admin' ? 'admin' : 'evaluator',
            u.dept || '',
            u.personnelId || '',
            u.nationalCode || '',
            u.passwordHash,
            Number(u.createdAt || Date.now())
          );
        }

        const insertWs = this.db.prepare(`
          INSERT OR IGNORE INTO workspaces
            (id, org, examiner, owner_id, owner_email, allowed_emails_json)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const w of workspaces) {
          if (!w?.id) continue;
          insertWs.run(
            w.id,
            w.org || 'سازمان من',
            w.examiner || '',
            w.ownerId || 'internal_admin',
            w.ownerEmail || 'admin@internal.local',
            JSON.stringify(Array.isArray(w.allowedEmails) ? w.allowedEmails : [])
          );
        }

        const insertPerson = this.db.prepare(`
          INSERT OR IGNORE INTO people
            (id, workspace_id, owner_id, allowed_emails_json, name, code, kind, dept, job, age, consent, created, created_by_uid, created_by_email)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const p of people) {
          if (!p?.id || !p?.workspaceId || !p?.name) continue;
          insertPerson.run(
            p.id,
            p.workspaceId,
            p.ownerId || 'internal_admin',
            JSON.stringify(Array.isArray(p.allowedEmails) ? p.allowedEmails : []),
            p.name,
            p.code || '',
            p.kind === 'candidate' ? 'candidate' : 'employee',
            p.dept || '',
            p.job || '',
            p.age || '',
            p.consent === false ? 0 : 1,
            Number(p.created || Date.now()),
            p.createdByUid || '',
            p.createdByEmail || ''
          );
        }

        const insertResult = this.db.prepare(`
          INSERT OR IGNORE INTO results
            (id, workspace_id, person_id, owner_id, allowed_emails_json, test_id, date, computer_label, recorded_by_uid, recorded_by_email, examiner, answers_json, task_metrics_json, dims_json, flags_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of results) {
          if (!r?.id || !r?.workspaceId || !r?.personId || !r?.testId) continue;
          insertResult.run(
            r.id,
            r.workspaceId,
            r.personId,
            r.ownerId || 'internal_admin',
            JSON.stringify(Array.isArray(r.allowedEmails) ? r.allowedEmails : []),
            r.testId,
            Number(r.date || Date.now()),
            r.computerLabel || '',
            r.recordedByUid || '',
            r.recordedByEmail || '',
            r.examiner || '',
            Array.isArray(r.answers) ? JSON.stringify(r.answers) : null,
            r.taskMetrics && typeof r.taskMetrics === 'object'
              ? JSON.stringify(r.taskMetrics)
              : null,
            JSON.stringify(Array.isArray(r.dims) ? r.dims : []),
            JSON.stringify(Array.isArray(r.flags) ? r.flags : [])
          );
        }
      });

      const migratedPath = `${legacyPath}.migrated`;
      if (!fs.existsSync(migratedPath)) {
        fs.renameSync(legacyPath, migratedPath);
      }
      console.log('Migrated legacy JSON store to central SQLite database.');
    } catch (err) {
      console.warn('Legacy JSON migration skipped:', err);
    }
  }

  private ensureDefaultWorkspace() {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM workspaces')
      .get() as { cnt: number };
    if (row.cnt === 0) {
      const def = defaultWorkspace();
      this.createWorkspace(def);
    }
  }

  // --- Users ---

  hasAdminUser(): boolean {
    const row = this.db
      .prepare("SELECT 1 AS found FROM users WHERE role = 'admin' LIMIT 1")
      .get() as { found?: number } | undefined;
    return Boolean(row?.found);
  }

  getAllUsers(): StoredAuthUser[] {
    const rows = this.db
      .prepare(
        'SELECT id, username, name, role, dept, personnel_id, national_code, password_hash, created_at FROM users ORDER BY created_at ASC'
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      username: String(r.username),
      name: String(r.name),
      role: r.role === 'admin' ? 'admin' : 'evaluator',
      dept: String(r.dept ?? ''),
      personnelId: String(r.personnel_id ?? ''),
      nationalCode: String(r.national_code ?? ''),
      passwordHash: String(r.password_hash),
      createdAt: Number(r.created_at),
    }));
  }

  findUserByUsername(username: string): StoredAuthUser | null {
    const r = this.db
      .prepare(
        'SELECT id, username, name, role, dept, personnel_id, national_code, password_hash, created_at FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1'
      )
      .get(username) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      username: String(r.username),
      name: String(r.name),
      role: r.role === 'admin' ? 'admin' : 'evaluator',
      dept: String(r.dept ?? ''),
      personnelId: String(r.personnel_id ?? ''),
      nationalCode: String(r.national_code ?? ''),
      passwordHash: String(r.password_hash),
      createdAt: Number(r.created_at),
    };
  }

  findUserById(id: string): StoredAuthUser | null {
    const r = this.db
      .prepare(
        'SELECT id, username, name, role, dept, personnel_id, national_code, password_hash, created_at FROM users WHERE id = ? LIMIT 1'
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      username: String(r.username),
      name: String(r.name),
      role: r.role === 'admin' ? 'admin' : 'evaluator',
      dept: String(r.dept ?? ''),
      personnelId: String(r.personnel_id ?? ''),
      nationalCode: String(r.national_code ?? ''),
      passwordHash: String(r.password_hash),
      createdAt: Number(r.created_at),
    };
  }

  hasPersonnelLoginConflict(identifier: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS found FROM users
         WHERE LOWER(username) = LOWER(?)
            OR (personnel_id != '' AND personnel_id = ?)
            OR (national_code != '' AND national_code = ?)
         LIMIT 1`
      )
      .get(identifier, identifier, identifier) as { found?: number } | undefined;
    return Boolean(row?.found);
  }

  countAdmins(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'")
      .get() as { cnt: number };
    return Number(row.cnt || 0);
  }

  createUser(user: StoredAuthUser): void {
    this.db
      .prepare(
        `INSERT INTO users
          (id, username, name, role, dept, personnel_id, national_code, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        user.id,
        user.username,
        user.name,
        user.role,
        user.dept,
        user.personnelId,
        user.nationalCode,
        user.passwordHash,
        user.createdAt
      );
  }

  updateUserPassword(id: string, passwordHash: string): void {
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, id);
  }

  deleteUser(id: string): void {
    this.runInTransaction(() => {
      this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    });
  }

  // --- Workspaces ---

  getWorkspaces(): StoredWorkspace[] {
    const rows = this.db
      .prepare(
        'SELECT id, org, examiner, owner_id, owner_email, allowed_emails_json FROM workspaces'
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      org: String(r.org),
      examiner: String(r.examiner),
      ownerId: String(r.owner_id),
      ownerEmail: String(r.owner_email),
      allowedEmails: parseJsonArray<string>(r.allowed_emails_json),
    }));
  }

  getWorkspaceById(wsId: string): StoredWorkspace | null {
    const r = this.db
      .prepare(
        'SELECT id, org, examiner, owner_id, owner_email, allowed_emails_json FROM workspaces WHERE id = ? LIMIT 1'
      )
      .get(wsId) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      org: String(r.org),
      examiner: String(r.examiner),
      ownerId: String(r.owner_id),
      ownerEmail: String(r.owner_email),
      allowedEmails: parseJsonArray<string>(r.allowed_emails_json),
    };
  }

  createWorkspace(ws: StoredWorkspace): void {
    this.db
      .prepare(
        `INSERT INTO workspaces (id, org, examiner, owner_id, owner_email, allowed_emails_json)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        ws.id,
        ws.org,
        ws.examiner,
        ws.ownerId,
        ws.ownerEmail,
        JSON.stringify(ws.allowedEmails)
      );
  }

  updateWorkspaceMeta(wsId: string, org: string, examiner: string): void {
    this.db
      .prepare('UPDATE workspaces SET org = ?, examiner = ? WHERE id = ?')
      .run(org, examiner, wsId);
  }

  // --- People ---

  private mapPersonRow(r: Record<string, unknown>): StoredPerson {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      ownerId: String(r.owner_id),
      allowedEmails: parseJsonArray<string>(r.allowed_emails_json),
      name: String(r.name),
      code: String(r.code ?? ''),
      kind: r.kind === 'candidate' ? 'candidate' : 'employee',
      dept: String(r.dept ?? ''),
      job: String(r.job ?? ''),
      age: String(r.age ?? ''),
      consent: Boolean(Number(r.consent)),
      created: Number(r.created),
      createdByUid: String(r.created_by_uid ?? ''),
      createdByEmail: String(r.created_by_email ?? ''),
    };
  }

  getPeopleByWorkspace(wsId: string): StoredPerson[] {
    const rows = this.db
      .prepare('SELECT * FROM people WHERE workspace_id = ? ORDER BY created DESC')
      .all(wsId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapPersonRow(r));
  }

  getPersonById(wsId: string, personId: string): StoredPerson | null {
    const r = this.db
      .prepare('SELECT * FROM people WHERE workspace_id = ? AND id = ? LIMIT 1')
      .get(wsId, personId) as Record<string, unknown> | undefined;
    return r ? this.mapPersonRow(r) : null;
  }

  findAnyPersonByCode(code: string): StoredPerson | null {
    const r = this.db
      .prepare('SELECT * FROM people WHERE TRIM(code) = ? LIMIT 1')
      .get(code) as Record<string, unknown> | undefined;
    return r ? this.mapPersonRow(r) : null;
  }

  createPerson(p: StoredPerson): void {
    this.db
      .prepare(
        `INSERT INTO people
          (id, workspace_id, owner_id, allowed_emails_json, name, code, kind, dept, job, age, consent, created, created_by_uid, created_by_email)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        p.id,
        p.workspaceId,
        p.ownerId,
        JSON.stringify(p.allowedEmails),
        p.name,
        p.code,
        p.kind,
        p.dept,
        p.job,
        p.age,
        p.consent ? 1 : 0,
        p.created,
        p.createdByUid,
        p.createdByEmail
      );
  }

  batchCreatePeople(
    ws: StoredWorkspace,
    items: unknown[],
    createdByUid: string,
    createdByEmail: string
  ): number {
    return this.runInTransaction(() => {
      const codeRows = this.db
        .prepare("SELECT code FROM people WHERE workspace_id = ? AND code != ''")
        .all(ws.id) as Array<{ code: string }>;
      const existingCodes = new Set(codeRows.map((r) => r.code.trim()));

      const stmt = this.db.prepare(
        `INSERT INTO people
          (id, workspace_id, owner_id, allowed_emails_json, name, code, kind, dept, job, age, consent, created, created_by_uid, created_by_email)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      let added = 0;
      const baseTs = Date.now();
      const allowedJson = JSON.stringify(ws.allowedEmails);

      for (let i = 0; i < items.length && i < 2000; i++) {
        const it = (items[i] || {}) as Record<string, unknown>;
        const name = cleanStr(it.name, 120);
        if (!name) continue;
        const code = cleanStr(it.code, 40);
        if (code && existingCodes.has(code)) continue;
        if (code) existingCodes.add(code);

        stmt.run(
          `${makeSafeId('p')}_${i}`,
          ws.id,
          ws.ownerId,
          allowedJson,
          name,
          code,
          it.kind === 'candidate' ? 'candidate' : 'employee',
          cleanStr(it.dept, 100),
          cleanStr(it.job, 100),
          cleanStr(it.age, 10),
          1,
          baseTs - i,
          createdByUid,
          createdByEmail
        );
        added++;
      }
      return added;
    });
  }

  updatePerson(
    wsId: string,
    personId: string,
    fields: {
      name: string;
      code: string;
      kind: 'candidate' | 'employee';
      dept: string;
      job: string;
      age: string;
    }
  ): boolean {
    const info = this.db
      .prepare(
        `UPDATE people
         SET name = ?, code = ?, kind = ?, dept = ?, job = ?, age = ?
         WHERE workspace_id = ? AND id = ?`
      )
      .run(
        fields.name,
        fields.code,
        fields.kind,
        fields.dept,
        fields.job,
        fields.age,
        wsId,
        personId
      );
    return Number(info.changes) > 0;
  }

  deletePerson(wsId: string, personId: string): void {
    this.runInTransaction(() => {
      this.db
        .prepare('DELETE FROM results WHERE workspace_id = ? AND person_id = ?')
        .run(wsId, personId);
      this.db
        .prepare('DELETE FROM people WHERE workspace_id = ? AND id = ?')
        .run(wsId, personId);
    });
  }

  // --- Results ---

  private mapResultRow(r: Record<string, unknown>): StoredResult {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      personId: String(r.person_id),
      ownerId: String(r.owner_id),
      allowedEmails: parseJsonArray<string>(r.allowed_emails_json),
      testId: String(r.test_id),
      date: Number(r.date),
      computerLabel: String(r.computer_label ?? ''),
      recordedByUid: String(r.recorded_by_uid ?? ''),
      recordedByEmail: String(r.recorded_by_email ?? ''),
      examiner: String(r.examiner ?? ''),
      answers: r.answers_json ? parseJsonArray<number>(r.answers_json) : undefined,
      taskMetrics: parseJsonObject(r.task_metrics_json),
      dims: parseJsonArray<unknown>(r.dims_json),
      flags: parseJsonArray<unknown>(r.flags_json),
    };
  }

  getResultsByWorkspace(wsId: string): StoredResult[] {
    const rows = this.db
      .prepare('SELECT * FROM results WHERE workspace_id = ? ORDER BY date DESC')
      .all(wsId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapResultRow(r));
  }

  createResult(r: StoredResult): void {
    this.db
      .prepare(
        `INSERT INTO results
          (id, workspace_id, person_id, owner_id, allowed_emails_json, test_id, date, computer_label, recorded_by_uid, recorded_by_email, examiner, answers_json, task_metrics_json, dims_json, flags_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        r.id,
        r.workspaceId,
        r.personId,
        r.ownerId,
        JSON.stringify(r.allowedEmails),
        r.testId,
        r.date,
        r.computerLabel,
        r.recordedByUid,
        r.recordedByEmail,
        r.examiner,
        r.answers !== undefined ? JSON.stringify(r.answers) : null,
        r.taskMetrics !== undefined ? JSON.stringify(r.taskMetrics) : null,
        JSON.stringify(r.dims),
        JSON.stringify(r.flags)
      );
  }

  deleteResult(wsId: string, resultId: string): void {
    this.db
      .prepare('DELETE FROM results WHERE workspace_id = ? AND id = ?')
      .run(wsId, resultId);
  }

  wipeWorkspace(wsId: string): void {
    this.runInTransaction(() => {
      this.db.prepare('DELETE FROM results WHERE workspace_id = ?').run(wsId);
      this.db.prepare('DELETE FROM people WHERE workspace_id = ?').run(wsId);
    });
  }

  importBackup(
    ws: StoredWorkspace,
    mode: 'merge' | 'replace',
    backup: { org?: string; examiner?: string; people: Array<Record<string, unknown>> },
    computerLabel: string,
    actorUid: string,
    actorEmail: string
  ): { importedPeople: number; importedResults: number } {
    return this.runInTransaction(() => {
      if (mode === 'replace') {
        this.db.prepare('DELETE FROM results WHERE workspace_id = ?').run(ws.id);
        this.db.prepare('DELETE FROM people WHERE workspace_id = ?').run(ws.id);
        if (backup.org !== undefined || backup.examiner !== undefined) {
          this.db
            .prepare('UPDATE workspaces SET org = ?, examiner = ? WHERE id = ?')
            .run(
              cleanStr(backup.org, 120) || ws.org,
              cleanStr(backup.examiner, 120) || ws.examiner,
              ws.id
            );
        }
      }

      const idRows = this.db
        .prepare('SELECT id FROM people WHERE workspace_id = ?')
        .all(ws.id) as Array<{ id: string }>;
      const existingIds = new Set(idRows.map((r) => r.id));

      const insertPerson = this.db.prepare(
        `INSERT INTO people
          (id, workspace_id, owner_id, allowed_emails_json, name, code, kind, dept, job, age, consent, created, created_by_uid, created_by_email)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insertResult = this.db.prepare(
        `INSERT OR IGNORE INTO results
          (id, workspace_id, person_id, owner_id, allowed_emails_json, test_id, date, computer_label, recorded_by_uid, recorded_by_email, examiner, answers_json, task_metrics_json, dims_json, flags_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      let importedPeople = 0;
      let importedResults = 0;
      const allowedJson = JSON.stringify(ws.allowedEmails);
      const safeLabel = cleanStr(computerLabel, 80) || 'بازیابی پشتیبان';

      for (const rawP of backup.people) {
        if (!rawP || !rawP.name) continue;
        const rawId = cleanStr(rawP.id, 128);
        const pid = rawId && !existingIds.has(rawId) ? rawId : makeSafeId('p');
        if (existingIds.has(pid)) continue;
        existingIds.add(pid);

        insertPerson.run(
          pid,
          ws.id,
          ws.ownerId,
          allowedJson,
          cleanStr(rawP.name, 120),
          cleanStr(rawP.code, 40),
          rawP.kind === 'employee' ? 'employee' : 'candidate',
          cleanStr(rawP.dept, 100),
          cleanStr(rawP.job, 100),
          cleanStr(rawP.age, 10),
          1,
          Number(rawP.created || Date.now()),
          actorUid,
          actorEmail
        );
        importedPeople++;

        const rawResults = Array.isArray(rawP.results) ? rawP.results : [];
        for (const rawR of rawResults as Array<Record<string, unknown>>) {
          const testId = cleanStr(rawR?.testId, 32);
          if (!VALID_TEST_IDS.has(testId) || !Array.isArray(rawR.dims) || rawR.dims.length === 0) {
            continue;
          }
          const answers = Array.isArray(rawR.answers)
            ? rawR.answers.map(Number)
            : Array.isArray(rawR.data)
              ? rawR.data.map(Number)
              : undefined;
          const taskMetrics =
            rawR.taskMetrics && typeof rawR.taskMetrics === 'object' && !Array.isArray(rawR.taskMetrics)
              ? (rawR.taskMetrics as Record<string, unknown>)
              : !Array.isArray(rawR.data) && rawR.data && typeof rawR.data === 'object'
                ? (rawR.data as Record<string, unknown>)
                : undefined;

          insertResult.run(
            cleanStr(rawR.id, 128) || makeSafeId('r'),
            ws.id,
            pid,
            ws.ownerId,
            allowedJson,
            testId,
            Number(rawR.date || Date.now()),
            safeLabel,
            actorUid,
            actorEmail,
            ws.examiner,
            answers ? JSON.stringify(answers) : null,
            taskMetrics ? JSON.stringify(taskMetrics) : null,
            JSON.stringify(rawR.dims),
            JSON.stringify(Array.isArray(rawR.flags) ? rawR.flags : [])
          );
          importedResults++;
        }
      }

      return { importedPeople, importedResults };
    });
  }

  // --- Persistent Sessions ---

  saveSession(tokenHash: string, user: SessionUser, expiresAt: number, maxSessions: number): void {
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    const cntRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM sessions').get() as { cnt: number };
    if (cntRow.cnt >= maxSessions) {
      this.db
        .prepare(
          'DELETE FROM sessions WHERE token_hash IN (SELECT token_hash FROM sessions ORDER BY expires_at ASC LIMIT ?)'
        )
        .run(cntRow.cnt - maxSessions + 1);
    }
    this.db
      .prepare(
        `INSERT OR REPLACE INTO sessions (token_hash, user_id, user_json, expires_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(tokenHash, user.id, JSON.stringify(user), expiresAt);
  }

  getSession(tokenHash: string): ActiveSession | null {
    const row = this.db
      .prepare('SELECT token_hash, user_json, expires_at FROM sessions WHERE token_hash = ? LIMIT 1')
      .get(tokenHash) as { token_hash: string; user_json: string; expires_at: number } | undefined;
    if (!row) return null;
    if (Number(row.expires_at) <= Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    try {
      const user = JSON.parse(row.user_json) as SessionUser;
      return {
        tokenHash: row.token_hash,
        user,
        expiresAt: Number(row.expires_at),
      };
    } catch {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  pruneExpiredSessions(): void {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  }

  getHealthStats(): {
    database: string;
    workspaces: number;
    people: number;
    results: number;
  } {
    const ws = this.db.prepare('SELECT COUNT(*) AS c FROM workspaces').get() as { c: number };
    const ppl = this.db.prepare('SELECT COUNT(*) AS c FROM people').get() as { c: number };
    const res = this.db.prepare('SELECT COUNT(*) AS c FROM results').get() as { c: number };
    return {
      database: 'sqlite-wal',
      workspaces: Number(ws.c || 0),
      people: Number(ppl.c || 0),
      results: Number(res.c || 0),
    };
  }

  backupTo(destinationPath: string): void {
    const dir = path.dirname(destinationPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
    // Use VACUUM INTO for a consistent snapshot of the central SQLite DB
    const escaped = destinationPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
  }

  close(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore checkpoint error during close
    }
    try {
      this.db.close();
    } catch {
      // ignore close error
    }
  }
}
