import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  CentralDatabase,
  cleanStr,
  makeSafeId,
  VALID_TEST_IDS,
  type ActiveSession,
  type SessionUser,
  type StoredAuthUser,
  type StoredPerson,
} from './server-db.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const pkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')
) as { version: string };

function normalizeBasePath(raw?: string): string {
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

const PORT = Number(process.env.PORT || 3000);
const HOST = (process.env.HOST || '0.0.0.0').trim() || '0.0.0.0';
const BASE_PATH = normalizeBasePath(process.env.BASE_PATH);
const DATA_DIR = path.resolve(__dirname, process.env.DATA_DIR || '.data');
const EXPLICIT_DB_PATH = process.env.DB_PATH || process.env.SHARED_DB_PATH || '';
const DB_PATH = EXPLICIT_DB_PATH ? path.resolve(__dirname, EXPLICIT_DB_PATH) : undefined;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_SESSIONS = 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILURES = 10;

interface AuthedRequest extends Request {
  session?: ActiveSession;
}

const db = new CentralDatabase(DATA_DIR, DB_PATH);
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function constantTimeStringMatch(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

function getEnvAdminPasscode(): string {
  return (process.env.ADMIN_PASSCODE || '').trim();
}

function getEnvAdminUsername(): string {
  return (process.env.ADMIN_USERNAME || 'admin').trim() || 'admin';
}

function pruneExpired() {
  db.pruneExpiredSessions();
  const now = Date.now();
  for (const [ip, rec] of loginAttempts.entries()) {
    if (rec.resetAt <= now) {
      loginAttempts.delete(ip);
    }
  }
}

setInterval(pruneExpired, 60_000).unref();

function issueSession(user: SessionUser): string {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(token);
  db.saveSession(tokenHash, user, Date.now() + SESSION_TTL_MS, MAX_SESSIONS);
  return token;
}

function extractBearerToken(req: Request): string {
  const hdr = req.headers.authorization;
  if (!hdr || typeof hdr !== 'string' || !hdr.startsWith('Bearer ')) return '';
  return hdr.slice(7).trim();
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'احراز هویت انجام نشده است.' });
    return;
  }
  const sess = db.getSession(sha256Hex(token));
  if (!sess) {
    res.status(401).json({ error: 'نشست کاربری منقضی یا نامعتبر است.' });
    return;
  }
  req.session = sess;
  next();
}

function requirePrivileged(req: AuthedRequest, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    const user = req.session?.user;
    if (!user || !user.hasResultAccess || (user.role !== 'admin' && user.role !== 'evaluator')) {
      res.status(403).json({
        error: 'دسترسی به اطلاعات محرمانه فقط برای مدیران و ارزیابان مجاز است.',
      });
      return;
    }
    next();
  });
}

function requireAdminOnly(req: AuthedRequest, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    const user = req.session?.user;
    if (!user || !user.hasResultAccess || user.role !== 'admin') {
      res.status(403).json({ error: 'این عملیات فقط توسط مدیر ارشد سیستم مجاز است.' });
      return;
    }
    next();
  });
}

function isAllowedOrigin(origin: string, req: Request): boolean {
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();

    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === 'tauri.localhost' ||
      origin === 'tauri://localhost'
    ) {
      return true;
    }

    const reqHost = (req.headers['x-forwarded-host'] || req.headers.host || '')
      .toString()
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (reqHost && (parsed.host.toLowerCase() === reqHost || host === reqHost.split(':')[0])) {
      return true;
    }

    if (parsed.protocol === 'https:' && host.endsWith('.run.app')) {
      return true;
    }

    const extra = (process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (extra.includes(origin)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function getClientIp(req: Request): string {
  const fwd = (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim();
  return fwd || req.ip || 'unknown';
}

function isRateLimited(ip: string): boolean {
  const rec = loginAttempts.get(ip);
  if (!rec) return false;
  if (rec.resetAt <= Date.now()) {
    loginAttempts.delete(ip);
    return false;
  }
  return rec.count >= MAX_LOGIN_FAILURES;
}

function recordLoginFailure(ip: string) {
  const now = Date.now();
  const existing = loginAttempts.get(ip);
  if (!existing || existing.resetAt <= now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    existing.count += 1;
  }
}

function clearLoginFailures(ip: string) {
  loginAttempts.delete(ip);
}

function employeeMatchesPerson(user: SessionUser, person: StoredPerson): boolean {
  const userCodes = new Set(
    [user.personnelId, user.nationalCode]
      .map((c) => c.trim())
      .filter((c) => c && c !== '0000000000' && c !== '99999')
  );
  if (person.createdByUid === user.id) return true;
  if (person.code && userCodes.has(person.code.trim())) return true;
  if (person.nationalCode && userCodes.has(person.nationalCode.trim())) return true;
  return false;
}

function buildApiRouter(): express.Router {
  const router = express.Router();

  router.use(express.json({ limit: '1mb' }));

  router.use((req: Request, res: Response, next: NextFunction) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (origin && isAllowedOrigin(origin, req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  router.get('/health', (_req: Request, res: Response) => {
    const stats = db.getHealthStats();
    res.json({
      ok: true,
      service: 'ravansanj-sanati-internal-backend',
      version: pkg.version,
      basePath: BASE_PATH || '/',
      timestamp: Date.now(),
      ...stats,
    });
  });

  router.get('/auth/status', (_req: Request, res: Response) => {
    const envConfigured = Boolean(getEnvAdminPasscode());
    const hasStoredAdmin = db.hasAdminUser();
    res.json({
      ok: true,
      adminClaimed: envConfigured || hasStoredAdmin,
      envAdminConfigured: envConfigured,
      version: pkg.version,
      basePath: BASE_PATH || '/',
      database: 'sqlite-wal',
    });
  });

  router.post('/auth/bootstrap-admin', (req: Request, res: Response) => {
    const envPass = getEnvAdminPasscode();
    const hasStoredAdmin = db.hasAdminUser();

    if (envPass || hasStoredAdmin) {
      res.status(409).json({ error: 'حساب مدیر ارشد قبلاً راه‌اندازی شده است.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const username = cleanStr(body.username, 64);
    const password = typeof body.password === 'string' ? body.password : '';
    const name = cleanStr(body.name, 120) || 'مدیر ارشد سیستم';

    if (!/^[a-zA-Z0-9_.-]{3,64}$/.test(username)) {
      res.status(400).json({ error: 'نام کاربری باید حداقل ۳ کاراکتر انگلیسی/عدد باشد.' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'رمز عبور مدیر ارشد باید حداقل ۸ کاراکتر باشد.' });
      return;
    }

    const newAdmin: StoredAuthUser = {
      id: makeSafeId('adm'),
      username,
      name,
      role: 'admin',
      dept: 'ایمنی و بهداشت / مدیریت',
      personnelId: '1001',
      nationalCode: '',
      passwordHash: hashPassword(password),
      createdAt: Date.now(),
    };

    db.createUser(newAdmin);

    const sessionUser: SessionUser = {
      id: newAdmin.id,
      personnelId: newAdmin.personnelId,
      name: newAdmin.name,
      nationalCode: '',
      mobile: '',
      dept: newAdmin.dept,
      hireDate: '',
      role: 'admin',
      username: newAdmin.username,
      hasResultAccess: true,
    };
    const token = issueSession(sessionUser);
    res.status(201).json({ token, user: sessionUser });
  });

  router.post('/auth/login', (req: Request, res: Response) => {
    const ip = getClientIp(req);
    if (isRateLimited(ip)) {
      res.status(429).json({
        error: 'تعداد تلاش‌های ناموفق بیش از حد مجاز است؛ لطفاً ۱۵ دقیقه بعد دوباره تلاش کنید.',
      });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const username = cleanStr(body.username, 64);
    const password = typeof body.password === 'string' ? body.password : '';

    if (!username || !password) {
      res.status(400).json({ error: 'نام کاربری و رمز عبور الزامی است.' });
      return;
    }

    const envPass = getEnvAdminPasscode();
    const envUser = getEnvAdminUsername();

    // 1. Check configured environment admin override
    if (
      envPass &&
      username.toLowerCase() === envUser.toLowerCase() &&
      constantTimeStringMatch(password, envPass)
    ) {
      clearLoginFailures(ip);
      const sessionUser: SessionUser = {
        id: 'env_admin',
        personnelId: '1001',
        name: 'مدیر ارشد سیستم',
        nationalCode: '',
        mobile: '',
        dept: 'مدیریت سیستم',
        hireDate: '',
        role: 'admin',
        username: envUser,
        hasResultAccess: true,
        isEnvAdmin: true,
      };
      const token = issueSession(sessionUser);
      res.json({ token, user: sessionUser });
      return;
    }

    // 2. Check scrypt-hashed stored privileged accounts (admin/evaluator ONLY)
    const matched = db.findUserByUsername(username);
    if (!matched || !verifyPassword(password, matched.passwordHash)) {
      recordLoginFailure(ip);
      res.status(401).json({ error: 'نام کاربری یا رمز عبور اشتباه است.' });
      return;
    }

    clearLoginFailures(ip);
    const sessionUser: SessionUser = {
      id: matched.id,
      personnelId: matched.personnelId,
      name: matched.name,
      nationalCode: matched.nationalCode,
      mobile: '',
      dept: matched.dept,
      hireDate: '',
      role: matched.role,
      username: matched.username,
      hasResultAccess: true,
    };
    const token = issueSession(sessionUser);
    res.json({ token, user: sessionUser });
  });

  router.post('/auth/personnel-login', (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const identifier = cleanStr(body.identifier, 64);

    if (!identifier) {
      res.status(400).json({ error: 'کد ملی یا کد پرسنلی را وارد کنید.' });
      return;
    }

    const envUser = getEnvAdminUsername();

    // Block impersonation or password bypass of any privileged account from personnel login
    const conflictsPrivileged =
      identifier.toLowerCase() === envUser.toLowerCase() ||
      db.hasPersonnelLoginConflict(identifier);

    if (conflictsPrivileged) {
      res.status(403).json({
        error:
          'این شناسه متعلق به حساب مدیریتی یا ارزیاب است؛ لطفاً از بخش مدیران با رمز عبور وارد شوید.',
      });
      return;
    }

    const matchedPerson = db.findAnyPersonByCode(identifier);

    const sessionUser: SessionUser = {
      id: `emp_${sha256Hex(identifier).slice(0, 16)}`,
      personnelId: matchedPerson ? matchedPerson.code || identifier : identifier,
      name: matchedPerson ? matchedPerson.name : 'پرسنل گرامی',
      nationalCode:
        matchedPerson?.nationalCode ||
        (/^\d{10}$/.test(identifier) ? identifier : '0000000000'),
      mobile: matchedPerson?.mobile || '',
      dept: matchedPerson?.dept || 'عمومی',
      hireDate: matchedPerson?.hireDate || '',
      role: 'employee',
      hasResultAccess: false,
    };

    const token = issueSession(sessionUser);
    res.json({ token, user: sessionUser });
  });

  router.post('/auth/logout', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    if (token) {
      db.deleteSession(sha256Hex(token));
    }
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json({ user: req.session!.user });
  });

  router.post('/auth/change-password', requirePrivileged, (req: AuthedRequest, res: Response) => {
    const user = req.session!.user;
    if (user.isEnvAdmin || user.id === 'env_admin') {
      res.status(400).json({
        error: 'رمز مدیر محیطی از طریق متغیر ADMIN_PASSCODE در تنظیمات سرور مدیریت می‌شود.',
      });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

    if (!currentPassword || newPassword.length < 8 || newPassword.length > 128) {
      res
        .status(400)
        .json({ error: 'رمز عبور فعلی و رمز جدید (حداقل ۸ کاراکتر) را وارد کنید.' });
      return;
    }

    const existing = db.findUserById(user.id);
    if (!existing || !verifyPassword(currentPassword, existing.passwordHash)) {
      res.status(401).json({ error: 'رمز عبور فعلی نادرست است.' });
      return;
    }

    db.updateUserPassword(user.id, hashPassword(newPassword));
    res.json({ ok: true });
  });

  router.get('/auth/users', requireAdminOnly, (_req: AuthedRequest, res: Response) => {
    const safeUsers = db.getAllUsers().map((u) => ({
      id: u.id,
      username: u.username,
      name: u.name,
      role: u.role,
      dept: u.dept,
      createdAt: u.createdAt,
    }));
    res.json({ users: safeUsers });
  });

  router.post('/auth/users', requireAdminOnly, (req: AuthedRequest, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const username = cleanStr(body.username, 64);
    const name = cleanStr(body.name, 120);
    const dept = cleanStr(body.dept, 100) || 'ایمنی و بهداشت';
    const role = body.role === 'admin' ? 'admin' : 'evaluator';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!/^[a-zA-Z0-9_.-]{3,64}$/.test(username)) {
      res.status(400).json({ error: 'نام کاربری باید حداقل ۳ کاراکتر انگلیسی یا عدد باشد.' });
      return;
    }
    if (!name || password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'نام کامل و رمز عبور (حداقل ۸ کاراکتر) را وارد کنید.' });
      return;
    }

    if (
      username.toLowerCase() === getEnvAdminUsername().toLowerCase() ||
      db.findUserByUsername(username)
    ) {
      res.status(409).json({ error: 'این نام کاربری قبلاً ثبت شده است.' });
      return;
    }

    const created: StoredAuthUser = {
      id: makeSafeId('usr'),
      username,
      name,
      role,
      dept,
      personnelId: '',
      nationalCode: '',
      passwordHash: hashPassword(password),
      createdAt: Date.now(),
    };
    db.createUser(created);
    res.status(201).json({
      user: {
        id: created.id,
        username: created.username,
        name: created.name,
        role: created.role,
        dept: created.dept,
        createdAt: created.createdAt,
      },
    });
  });

  router.delete('/auth/users/:userId', requireAdminOnly, (req: AuthedRequest, res: Response) => {
    const targetId = cleanStr(req.params.userId, 128);
    if (targetId === req.session!.user.id) {
      res.status(400).json({ error: 'امکان حذف حساب کاربری فعال خودتان وجود ندارد.' });
      return;
    }
    const target = db.findUserById(targetId);
    if (!target) {
      res.status(404).json({ error: 'کاربر یافت نشد.' });
      return;
    }
    if (target.role === 'admin') {
      if (db.countAdmins() <= 1 && !getEnvAdminPasscode()) {
        res.status(400).json({ error: 'حداقل یک حساب مدیر ارشد باید در سامانه باقی بماند.' });
        return;
      }
    }
    db.deleteUser(targetId);
    res.json({ ok: true });
  });

  // --- Shared Work Units Routes (interoperable across sycho, E.Form, and fire) ---

  router.get('/work-units', requireAuth, (req: AuthedRequest, res: Response) => {
    const wsId = cleanStr(req.query.workspaceId, 128) || 'ws_internal_default';
    res.json({ workUnits: db.getWorkUnits(wsId) });
  });

  router.get('/workspaces/:wsId/work-units', requireAuth, (req: AuthedRequest, res: Response) => {
    const wsId = cleanStr(req.params.wsId, 128);
    res.json({ workUnits: db.getWorkUnits(wsId) });
  });

  router.post(
    '/workspaces/:wsId/work-units',
    requirePrivileged,
    (req: AuthedRequest, res: Response) => {
      const wsId = cleanStr(req.params.wsId, 128);
      const ws = db.getWorkspaceById(wsId);
      if (!ws) {
        res.status(404).json({ error: 'پایگاه داده یافت نشد.' });
        return;
      }
      const body = (req.body || {}) as Record<string, unknown>;
      const name = cleanStr(body.name, 100);
      if (!name) {
        res.status(400).json({ error: 'نام واحد کاری الزامی است.' });
        return;
      }
      const riskRaw = cleanStr(body.riskLevel, 16);
      const riskLevel =
        riskRaw === 'low' || riskRaw === 'high' ? riskRaw : 'medium';
      const unit = db.upsertWorkUnit({
        workspaceId: wsId,
        code: cleanStr(body.code, 40),
        name,
        categoryId: cleanStr(body.categoryId, 40) || 'office',
        workSetting: cleanStr(body.workSetting, 40) || 'desk',
        workSettingLabel: cleanStr(body.workSettingLabel, 120) || 'سفارشی',
        description: cleanStr(body.description, 400),
        riskLevel,
        isCustom: body.isCustom !== false,
        sourceApp: cleanStr(body.sourceApp, 32) || 'sycho',
        metadata:
          body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
            ? (body.metadata as Record<string, unknown>)
            : {},
      });
      res.status(201).json({ workUnit: unit });
    }
  );

  router.delete(
    '/workspaces/:wsId/work-units/:unitId',
    requirePrivileged,
    (req: AuthedRequest, res: Response) => {
      const wsId = cleanStr(req.params.wsId, 128);
      const unitId = cleanStr(req.params.unitId, 128);
      db.deleteWorkUnit(wsId, unitId);
      res.json({ ok: true });
    }
  );

  // --- Protected Workspaces & Confidential Personnel/Results Routes ---

  router.get('/workspaces', requireAuth, (_req: AuthedRequest, res: Response) => {
    res.json({ workspaces: db.getWorkspaces() });
  });

  router.post('/workspaces', requirePrivileged, (req: AuthedRequest, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const org = cleanStr(body.org, 120);
    const examiner = cleanStr(body.examiner, 120) || req.session!.user.name;
    if (!org) {
      res.status(400).json({ error: 'نام سازمان الزامی است.' });
      return;
    }
    const id = makeSafeId('ws');
    const ownerEmail = `${req.session!.user.username || 'admin'}@internal.local`;
    db.createWorkspace({
      id,
      org,
      examiner,
      ownerId: req.session!.user.id,
      ownerEmail,
      allowedEmails: [ownerEmail],
    });
    res.status(201).json({ id });
  });

  router.put('/workspaces/:wsId/meta', requirePrivileged, (req: AuthedRequest, res: Response) => {
    const wsId = cleanStr(req.params.wsId, 128);
    const body = (req.body || {}) as Record<string, unknown>;
    const org = cleanStr(body.org, 120);
    const examiner = cleanStr(body.examiner, 120);
    const existing = db.getWorkspaceById(wsId);
    if (!existing) {
      res.status(404).json({ error: 'پایگاه داده یافت نشد.' });
      return;
    }
    db.updateWorkspaceMeta(wsId, org || existing.org, examiner || existing.examiner);
    res.json({ ok: true });
  });

  router.get('/workspaces/:wsId/data', requireAuth, (req: AuthedRequest, res: Response) => {
    const wsId = cleanStr(req.params.wsId, 128);
    const user = req.session!.user;

    const wsPeople = db.getPeopleByWorkspace(wsId);
    const wsResults = db.getResultsByWorkspace(wsId);

    if (user.hasResultAccess && (user.role === 'admin' || user.role === 'evaluator')) {
      res.json({ people: wsPeople, results: wsResults });
      return;
    }

    // Strict privacy isolation: employees ONLY receive their own profile and own results
    const ownPeople = wsPeople.filter((p) => employeeMatchesPerson(user, p));
    const ownIds = new Set(ownPeople.map((p) => p.id));
    const ownResults = wsResults.filter((r) => ownIds.has(r.personId));

    res.json({ people: ownPeople, results: ownResults });
  });

  router.post('/workspaces/:wsId/people', requireAuth, (req: AuthedRequest, res: Response) => {
    const wsId = cleanStr(req.params.wsId, 128);
    const user = req.session!.user;
    const ws = db.getWorkspaceById(wsId);
    if (!ws) {
      res.status(404).json({ error: 'پایگاه داده یافت نشد.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const name = cleanStr(body.name, 120);
    if (!name) {
      res.status(400).json({ error: 'نام فرد الزامی است.' });
      return;
    }
    const code = cleanStr(body.code, 40);

    // Employees may only create their own single profile
    if (!user.hasResultAccess) {
      const wsPeople = db.getPeopleByWorkspace(wsId);
      const existingOwn = wsPeople.find((p) => employeeMatchesPerson(user, p));
      if (existingOwn) {
        res.json({ id: existingOwn.id });
        return;
      }
      if (code && code !== user.personnelId && code !== user.nationalCode) {
        res.status(403).json({ error: 'امکان ثبت پرونده برای کد پرسنلی دیگر وجود ندارد.' });
        return;
      }
    }

    const id = makeSafeId('p');
    const person: StoredPerson = {
      id,
      workspaceId: wsId,
      ownerId: ws.ownerId,
      allowedEmails: ws.allowedEmails,
      name,
      code,
      nationalCode: cleanStr(body.nationalCode, 20),
      kind: user.hasResultAccess && body.kind === 'candidate' ? 'candidate' : 'employee',
      dept: cleanStr(body.dept, 100),
      job: cleanStr(body.job, 100),
      mobile: cleanStr(body.mobile, 30),
      age: cleanStr(body.age, 10),
      hireDate: cleanStr(body.hireDate, 30),
      consent: Boolean(body.consent ?? true),
      sourceApp: cleanStr(body.sourceApp, 32) || 'sycho',
      created: Date.now(),
      createdByUid: user.id,
      createdByEmail: `${user.username || user.personnelId}@internal.local`,
    };
    db.createPerson(person);
    res.status(201).json({ id });
  });

  router.post(
    '/workspaces/:wsId/people/batch',
    requirePrivileged,
    (req: AuthedRequest, res: Response) => {
      const wsId = cleanStr(req.params.wsId, 128);
      const ws = db.getWorkspaceById(wsId);
      if (!ws) {
        res.status(404).json({ error: 'پایگاه داده یافت نشد.' });
        return;
      }
      const items = Array.isArray((req.body as { items?: unknown[] })?.items)
        ? (req.body as { items: unknown[] }).items
        : [];
      const added = db.batchCreatePeople(
        ws,
        items,
        req.session!.user.id,
        `${req.session!.user.username || 'admin'}@internal.local`
      );
      res.json({ added });
    }
  );

  router.put(
    '/workspaces/:wsId/people/:personId',
    requirePrivileged,
    (req: AuthedRequest, res: Response) => {
      const wsId = cleanStr(req.params.wsId, 128);
      const personId = cleanStr(req.params.personId, 128);
      const body = (req.body || {}) as Record<string, unknown>;
      const existing = db.getPersonById(wsId, personId);
      if (!existing) {
        res.status(404).json({ error: 'پرونده یافت نشد.' });
        return;
      }
      db.updatePerson(wsId, personId, {
        name: cleanStr(body.name, 120) || existing.name,
        code: cleanStr(body.code, 40),
        kind: body.kind === 'employee' ? 'employee' : 'candidate',
        dept: cleanStr(body.dept, 100),
        job: cleanStr(body.job, 100),
        age: cleanStr(body.age, 10),
        nationalCode: body.nationalCode !== undefined ? cleanStr(body.nationalCode, 20) : undefined,
        mobile: body.mobile !== undefined ? cleanStr(body.mobile, 30) : undefined,
        hireDate: body.hireDate !== undefined ? cleanStr(body.hireDate, 30) : undefined,
      });
      res.json({ ok: true });
    }
  );

  router.delete(
    '/workspaces/:wsId/people/:personId',
    requirePrivileged,
    (req: AuthedRequest, res: Response) => {
      const wsId = cleanStr(req.params.wsId, 128);
      const personId = cleanStr(req.params.personId, 128);
      db.deletePerson(wsId, personId);
      res.json({ ok: true });
    }
  );

  router.post('/workspaces/:wsId/results', requireAuth, (req: AuthedRequest, res: Response) => {
    const wsId = cleanStr(req.params.wsId, 128);
    const user = req.session!.user;
    const ws = db.getWorkspaceById(wsId);
    if (!ws) {
      res.status(404).json({ error: 'پایگاه داده یافت نشد.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const personId = cleanStr(body.personId, 128);
    const testId = cleanStr(body.testId, 32);
    if (!VALID_TEST_IDS.has(testId)) {
      res.status(400).json({ error: 'شناسه آزمون نامعتبر است.' });
      return;
    }

    const person = db.getPersonById(wsId, personId);
    if (!person) {
      res.status(404).json({ error: 'پرونده فرد یافت نشد.' });
      return;
    }

    if (!user.hasResultAccess && !employeeMatchesPerson(user, person)) {
      res.status(403).json({ error: 'ثبت آزمون فقط برای پرونده شخصی خودتان مجاز است.' });
      return;
    }

    const dims = Array.isArray(body.dims) ? body.dims.slice(0, 12) : [];
    const flags = Array.isArray(body.flags) ? body.flags.slice(0, 12) : [];
    if (dims.length === 0) {
      res.status(400).json({ error: 'داده‌های امتیازدهی ناقص است.' });
      return;
    }

    const id = makeSafeId('r');
    db.createResult({
      id,
      workspaceId: wsId,
      personId,
      ownerId: ws.ownerId,
      allowedEmails: ws.allowedEmails,
      testId,
      date: Date.now(),
      computerLabel: cleanStr(body.computerLabel, 80) || 'سرور داخلی',
      recordedByUid: user.id,
      recordedByEmail: `${user.username || user.personnelId}@internal.local`,
      examiner: ws.examiner,
      answers: Array.isArray(body.answers) ? body.answers.slice(0, 40).map(Number) : undefined,
      taskMetrics:
        body.taskMetrics && typeof body.taskMetrics === 'object' && !Array.isArray(body.taskMetrics)
          ? (body.taskMetrics as Record<string, unknown>)
          : undefined,
      dims,
      flags,
    });
    res.status(201).json({ id });
  });

  router.delete(
    '/workspaces/:wsId/results/:resultId',
    requirePrivileged,
    (req: AuthedRequest, res: Response) => {
      const wsId = cleanStr(req.params.wsId, 128);
      const resultId = cleanStr(req.params.resultId, 128);
      db.deleteResult(wsId, resultId);
      res.json({ ok: true });
    }
  );

  router.post('/workspaces/:wsId/wipe', requirePrivileged, (req: AuthedRequest, res: Response) => {
    const wsId = cleanStr(req.params.wsId, 128);
    db.wipeWorkspace(wsId);
    res.json({ ok: true });
  });

  router.post(
    '/workspaces/:wsId/import',
    requirePrivileged,
    (req: AuthedRequest, res: Response) => {
      const wsId = cleanStr(req.params.wsId, 128);
      const ws = db.getWorkspaceById(wsId);
      if (!ws) {
        res.status(404).json({ error: 'پایگاه داده یافت نشد.' });
        return;
      }
      const body = (req.body || {}) as {
        mode?: 'merge' | 'replace';
        computerLabel?: string;
        backup?: { org?: string; examiner?: string; people?: Array<Record<string, unknown>> };
      };
      const mode = body.mode === 'replace' ? 'replace' : 'merge';
      const backup = body.backup;
      if (!backup || !Array.isArray(backup.people)) {
        res.status(400).json({ error: 'فایل پشتیبان معتبر نیست.' });
        return;
      }

      const result = db.importBackup(
        ws,
        mode,
        { org: backup.org, examiner: backup.examiner, people: backup.people },
        body.computerLabel || 'بازیابی پشتیبان',
        req.session!.user.id,
        `${req.session!.user.username || 'admin'}@internal.local`
      );
      res.json(result);
    }
  );

  router.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'مسیر API یافت نشد.' });
  });

  return router;
}

async function startServer() {
  // Support CLI backup invocation: `node server.ts --backup [outputPath]`
  const backupFlagIdx = process.argv.indexOf('--backup');
  if (backupFlagIdx !== -1) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const outArg = process.argv[backupFlagIdx + 1];
    const destPath = outArg
      ? path.resolve(outArg)
      : path.join(DATA_DIR, 'backups', `ravansanj-${stamp}.db`);
    db.backupTo(destPath);
    db.close();
    console.log(`SQLite backup written to: ${destPath}`);
    return;
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const apiRouter = buildApiRouter();

  // Mount API on BASE_PATH (e.g. /sycho/api) AND root /api so IIS Reverse Proxy works
  // whether URL Rewrite preserves or strips the sub-path prefix.
  if (BASE_PATH) {
    app.use(`${BASE_PATH}/api`, apiRouter);
  }
  app.use('/api', apiRouter);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const distIndex = path.join(distDir, 'index.html');
    if (!fs.existsSync(distIndex)) {
      console.warn(
        `[WARN] Production bundle not found at ${distIndex}. Run "npm run build" before starting in production.`
      );
    }

    const staticHandler = express.static(distDir, {
      index: 'index.html',
      maxAge: '1d',
      setHeaders: (res, filePath) => {
        if (path.basename(filePath) === 'index.html') {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    });

    if (BASE_PATH) {
      app.use(BASE_PATH, staticHandler);
    }
    app.use('/', staticHandler);

    const spaFallback = (req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      if (!fs.existsSync(distIndex)) {
        res.status(503).send('Application bundle is not built. Run npm run build first.');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(distIndex);
    };

    if (BASE_PATH) {
      app.get(`${BASE_PATH}/*`, spaFallback);
      app.get(BASE_PATH, spaFallback);
    }
    app.get('*', spaFallback);
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(
      `Ravansanj Sanati server listening on http://${HOST}:${PORT}${BASE_PATH || '/'} (SQLite WAL: ${db.dbPath})`
    );
  });

  const shutdown = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => {
      db.close();
      process.exit(0);
    }, 5000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void startServer();
