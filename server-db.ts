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

export interface StoredWorkUnit {
  id: string;
  workspaceId: string;
  code: string;
  name: string;
  normalizedName: string;
  categoryId: string;
  workSetting: string;
  workSettingLabel: string;
  description: string;
  riskLevel: 'low' | 'medium' | 'high';
  isCustom: boolean;
  isActive: boolean;
  sourceApp: string;
  metadata: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface StoredPerson {
  id: string;
  workspaceId: string;
  ownerId: string;
  allowedEmails: string[];
  name: string;
  code: string;
  nationalCode?: string;
  kind: 'candidate' | 'employee';
  workUnitId?: string | null;
  dept: string;
  job: string;
  mobile?: string;
  age: string;
  hireDate?: string;
  isActive?: boolean;
  consent: boolean;
  sourceApp?: string;
  metadata?: Record<string, unknown>;
  created: number;
  updatedAt?: number;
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
  people?: Array<Partial<StoredPerson>>;
  results?: Array<Partial<StoredResult>>;
}

interface SeedWorkUnitSpec {
  code: string;
  name: string;
  categoryId: string;
  workSetting: string;
  workSettingLabel: string;
  description: string;
  riskLevel: 'low' | 'medium' | 'high';
}

const STANDARD_WORK_UNITS: SeedWorkUnitSpec[] = [
  { code: 'PRD-01', name: 'تولید گالوانیزه', categoryId: 'production', workSetting: 'field', workSettingLabel: 'میدانی / خط تولید پیوسته', description: 'اپراتوری خطوط گالوانیزه، کنترل کشش، کوره و پوشش روی', riskLevel: 'high' },
  { code: 'PRD-02', name: 'تولید گالوانیزه و رنگی', categoryId: 'production', workSetting: 'field', workSettingLabel: 'میدانی / خط تولید و پوشش رنگ', description: 'اپراتوری خط رنگ و گالوانیزه، دقت در ثبات کیفیت سطح', riskLevel: 'high' },
  { code: 'PRD-03', name: 'تولید نورد سرد', categoryId: 'production', workSetting: 'field', workSettingLabel: 'میدانی / خط تولید سنگین', description: 'اپراتوری قفسه‌های نورد سرد، کنترل ضخامت و ایمنی ماشین‌آلات', riskLevel: 'high' },
  { code: 'PRD-04', name: 'تولید نورد سرد و اسید شویی', categoryId: 'production', workSetting: 'field', workSettingLabel: 'میدانی / خط تولید و فرآیند شیمیایی', description: 'اپراتوری ترکیبی نورد و وان‌های اسیدشویی با حساسیت ایمنی بالا', riskLevel: 'high' },
  { code: 'PRD-05', name: 'تولید اسید شویی', categoryId: 'production', workSetting: 'field', workSettingLabel: 'میدانی / خط تولید شیمیایی', description: 'کنترل وان‌های اسید، شست‌وشو و زدودن اکسید با تجهیزات حفاظت فردی', riskLevel: 'high' },
  { code: 'PRD-06', name: 'برش', categoryId: 'production', workSetting: 'field', workSettingLabel: 'میدانی / خط برش و آماده‌سازی', description: 'تنظیم تیغه‌ها، خط نواربری و طول‌بری دقیق ورق‌های فولادی', riskLevel: 'high' },
  { code: 'PRD-07', name: 'بسته بندی', categoryId: 'production', workSetting: 'field', workSettingLabel: 'میدانی / بسته‌بندی و آماده‌سازی ارسال', description: 'بسته‌بندی کویل و شیت، لیبل‌زنی و رعایت نظم تحویل محصول', riskLevel: 'medium' },
  { code: 'PRD-08', name: 'برش و بسته بندی', categoryId: 'production', workSetting: 'field', workSettingLabel: 'میدانی / برش و بسته‌بندی', description: 'عملیات هماهنگ خط برش و بسته‌بندی نهایی محصول', riskLevel: 'high' },
  { code: 'PRD-09', name: 'نقاشی', categoryId: 'production', workSetting: 'field', workSettingLabel: 'میدانی / رنگ‌آمیزی صنعتی', description: 'آماده‌سازی سطوح و اجرای پوشش‌های صنعتی و ساختمانی', riskLevel: 'high' },
  { code: 'PRD-10', name: 'بهره برداری', categoryId: 'production', workSetting: 'field', workSettingLabel: 'میدانی / راهبری تولید', description: 'هماهنگی و راهبری فرآیندهای خط تولید و بهره‌وری شیفت', riskLevel: 'high' },

  { code: 'TEC-01', name: 'فنی و مهندسی', categoryId: 'technical', workSetting: 'technical', workSettingLabel: 'ترکیبی (پشت‌میزی طراحی + میدانی نظارت فنی)', description: 'طراحی مهندسی، بهبود خطوط، نقشه‌خوانی و نظارت فنی پروژه', riskLevel: 'medium' },
  { code: 'TEC-02', name: 'تاسیسات', categoryId: 'technical', workSetting: 'technical', workSettingLabel: 'فنی-میدانی / تاسیسات سازمان', description: 'نگهداری سیستم‌های آب، بخار، کمپرسور، تهویه و تاسیسات', riskLevel: 'high' },
  { code: 'TEC-03', name: 'برق', categoryId: 'technical', workSetting: 'technical', workSettingLabel: 'فنی-میدانی / برق صنعتی و تابلو', description: 'عیب‌یابی تابلوهای قدرت، موتورها و ایمنی کار با ولتاژ بالا', riskLevel: 'high' },
  { code: 'TEC-04', name: 'الکترونیک', categoryId: 'technical', workSetting: 'technical', workSettingLabel: 'فنی-تخصصی / اتوماسیون و PLC', description: 'تعمیر بردها، سنسورها، درایوها و سیستم‌های کنترل دقیق', riskLevel: 'medium' },
  { code: 'TEC-05', name: 'هیدرولیک', categoryId: 'technical', workSetting: 'technical', workSettingLabel: 'فنی-میدانی / سیستم‌های هیدرولیک', description: 'تعمیر و تنظیم جک‌ها، پمپ‌ها و مدارهای فشارقوی', riskLevel: 'high' },
  { code: 'TEC-06', name: 'تعمیرات', categoryId: 'technical', workSetting: 'technical', workSettingLabel: 'فنی-میدانی / مکانیک و تعمیرات اضطراری', description: 'رفع خرابی‌های مکانیکی خطوط در حداقل زمان توقف تولید', riskLevel: 'high' },
  { code: 'TEC-07', name: 'نگهداری و تعمیرات', categoryId: 'technical', workSetting: 'technical', workSettingLabel: 'فنی-میدانی / نت پیشگیرانه (PM)', description: 'اجرای برنامه‌های نت پیشگیرانه، بازرسی دوره‌ای و ثبت سوابق تجهیز', riskLevel: 'high' },
  { code: 'TEC-08', name: 'ماشین سازی', categoryId: 'technical', workSetting: 'technical', workSettingLabel: 'فنی-کارگاهی / تراشکاری و ساخت قطعات', description: 'ساخت و بازسازی قطعات دقیق مکانیکی با ماشین‌ابزار', riskLevel: 'high' },
  { code: 'TEC-09', name: 'CNC سنگ', categoryId: 'technical', workSetting: 'technical', workSettingLabel: 'فنی-کارگاهی دقیق / ماشین‌کاری CNC', description: 'سنگ‌زنی غلتک‌های نورد با تلرانس میکرونی و برنامه‌نویسی CNC', riskLevel: 'medium' },
  { code: 'TEC-10', name: 'جوشکاری', categoryId: 'technical', workSetting: 'technical', workSettingLabel: 'فنی-میدانی / جوشکاری صنعتی', description: 'ساخت و تعمیر سازه‌های فلزی و قطعات تحت فشار در کارگاه و خط', riskLevel: 'high' },

  { code: 'QC-01', name: 'کنترل کیفیت', categoryId: 'quality', workSetting: 'lab', workSettingLabel: 'تحلیلی-میدانی / پایش کیفیت محصول', description: 'نمونه‌برداری، اندازه‌گیری ابعاد و انطباق محصول با استانداردها', riskLevel: 'medium' },
  { code: 'QC-02', name: 'تضمین کیفیت', categoryId: 'quality', workSetting: 'lab', workSettingLabel: 'پشت‌میزی تحلیلی / سیستم‌های کیفیت ISO', description: 'ممیزی فرآیندها، مستندسازی ایزو و تحلیل علل عدم انطباق', riskLevel: 'low' },
  { code: 'QC-03', name: 'آزمایشگاه', categoryId: 'quality', workSetting: 'lab', workSettingLabel: 'آزمایشگاهی / تست‌های شیمیایی و خواص مکانیکی', description: 'تست‌های آزمایشگاهی، شیمیایی و خواص مکانیکی', riskLevel: 'high' },
  { code: 'QC-04', name: 'کالیبراسیون', categoryId: 'quality', workSetting: 'lab', workSettingLabel: 'آزمایشگاهی-فنی / ابزار دقیق و کالیبراسیون', description: 'تنظیم و صحه‌گذاری دقیق تجهیزات اندازه‌گیری و سنسورها', riskLevel: 'low' },
  { code: 'QC-05', name: 'بازرسی', categoryId: 'quality', workSetting: 'lab', workSettingLabel: 'میدانی-نظارتی / بازرسی فنی و کیفیت', description: 'بازرسی عینی و غیرمخرب، ممیزی استانداردها و صدور تاییدیه', riskLevel: 'medium' },
  { code: 'QC-06', name: 'تحقیق و توسعه', categoryId: 'quality', workSetting: 'lab', workSettingLabel: 'پشت‌میزی-آزمایشگاهی / R&D و نوآوری', description: 'طراحی آزمایش، بهبود فرآیند و پژوهش مهندسی', riskLevel: 'low' },

  { code: 'LOG-01', name: 'انبار مواد اولیه و محصول', categoryId: 'logistics', workSetting: 'field', workSettingLabel: 'میدانی-ثبتی / مدیریت چیدمان و تحویل', description: 'تحویل‌گیری، جانمایی و ثبت دقیق ورود و خروج', riskLevel: 'high' },
  { code: 'LOG-02', name: 'انبار قطعات', categoryId: 'logistics', workSetting: 'field', workSettingLabel: 'ترکیبی (انبار + ثبت کد کالا)', description: 'کدگذاری، نگهداری قطعات یدکی حساس و تحویل به واحدهای فنی', riskLevel: 'medium' },
  { code: 'LOG-03', name: 'لیفتراک', categoryId: 'logistics', workSetting: 'field', workSettingLabel: 'میدانی / حمل‌ونقل و جابه‌جایی ایمن', description: 'اپراتوری لیفتراک در سالن‌ها و بارگیری با سرعت واکنش و ایمنی بالا', riskLevel: 'high' },

  { code: 'OFF-01', name: 'اداری', categoryId: 'office', workSetting: 'desk', workSettingLabel: 'پشت‌میزی / امور اداری و منابع انسانی', description: 'مکاتبات اداری، بایگانی پرسنلی، امور کارکنان و هماهنگی ستادی', riskLevel: 'low' },
  { code: 'OFF-02', name: 'مالی و صندوق', categoryId: 'office', workSetting: 'desk', workSettingLabel: 'پشت‌میزی / حسابداری و امور مالی', description: 'حسابداری صنعتی، خزانه‌داری، ثبت اسناد مالی و مغایرت‌گیری دقیق', riskLevel: 'low' },
  { code: 'OFF-03', name: 'آمار و برنامه ریزی', categoryId: 'office', workSetting: 'desk', workSettingLabel: 'پشت‌میزی تحلیلی / برنامه‌ریزی تولید', description: 'تحلیل داده‌های تولید، زمان‌بندی سفارش‌ها و گزارش‌گیری مدیریتی', riskLevel: 'low' },
  { code: 'OFF-04', name: 'انفورماتیک', categoryId: 'office', workSetting: 'desk', workSettingLabel: 'پشت‌میزی-فنی / فناوری اطلاعات و شبکه', description: 'پشتیبانی نرم‌افزار، شبکه، سخت‌افزار و امنیت سامانه‌های شرکت', riskLevel: 'low' },
  { code: 'OFF-05', name: 'دفتر مدیریت', categoryId: 'office', workSetting: 'desk', workSettingLabel: 'پشت‌میزی / هماهنگی اجرایی', description: 'برنامه‌ریزی جلسات، پیگیری مصوبات مدیریت و ارتباطات سازمانی', riskLevel: 'low' },
  { code: 'OFF-06', name: 'آموزش', categoryId: 'office', workSetting: 'desk', workSettingLabel: 'پشت‌میزی-ارتباطی / توسعه منابع انسانی', description: 'طراحی و اجرای دوره‌های آموزشی، نیازسنجی شغلی و توانمندسازی پرسنل', riskLevel: 'low' },
  { code: 'OFF-07', name: 'منابع انسانی', categoryId: 'office', workSetting: 'desk', workSettingLabel: 'پشت‌میزی-ارتباطی / جذب، ارزیابی و امور کارکنان', description: 'استخدام، نگهداشت سرمایه انسانی، ارزشیابی عملکرد و امور رفاهی', riskLevel: 'low' },
  { code: 'OFF-08', name: 'فناوری اطلاعات و نرم‌افزار', categoryId: 'office', workSetting: 'desk', workSettingLabel: 'پشت‌میزی-تحلیلی / IT، سیستم‌ها و توسعه نرم‌افزار', description: 'توسعه و پشتیبانی سامانه‌ها، پایگاه داده و زیرساخت شبکه', riskLevel: 'low' },
  { code: 'OFF-09', name: 'مدیریت پروژه و برنامه‌ریزی', categoryId: 'office', workSetting: 'desk', workSettingLabel: 'پشت‌میزی تحلیلی / PMO و کنترل پروژه', description: 'زمان‌بندی، بودجه‌بندی، هماهنگی تیم‌های اجرایی و پایش پیشرفت', riskLevel: 'low' },

  { code: 'MGT-01', name: 'مدیریت عملیات / کارخانه', categoryId: 'commercial', workSetting: 'leadership', workSettingLabel: 'مدیریتی (دفتر + بازدید میدانی واحدها)', description: 'رهبری عملیات سازمان، تصمیم‌گیری کلان و هماهنگی واحدها', riskLevel: 'low' },
  { code: 'MGT-02', name: 'مدیر فنی', categoryId: 'commercial', workSetting: 'leadership', workSettingLabel: 'مدیریتی-فنی (پشت‌میزی + میدانی)', description: 'راهبری کلان مهندسی، نت و پروژه‌های تجهیزاتی سازمان', riskLevel: 'medium' },
  { code: 'MGT-03', name: 'مدیران اجرایی و مشاوره ای', categoryId: 'commercial', workSetting: 'leadership', workSettingLabel: 'مدیریتی / راهبردی و مشاوره', description: 'سیاست‌گذاری، مشاوره اجرایی و نظارت بر عملکرد کلان واحدها', riskLevel: 'low' },
  { code: 'MGT-04', name: 'مدیرعامل و هیئت‌مدیره', categoryId: 'commercial', workSetting: 'leadership', workSettingLabel: 'مدیریت عالی / رهبری راهبردی', description: 'هدایت راهبردی سازمان، مذاکرات کلان و تصمیم‌گیری سطح بالا', riskLevel: 'low' },
  { code: 'COM-01', name: 'فروش', categoryId: 'commercial', workSetting: 'leadership', workSettingLabel: 'پشت‌میزی و ارتباطی / فروش و مشتری‌مداری', description: 'ارتباط با مشتریان، مذاکره فروش، پیگیری سفارش و توسعه بازار', riskLevel: 'low' },
  { code: 'COM-02', name: 'بازرگانی', categoryId: 'commercial', workSetting: 'leadership', workSettingLabel: 'پشت‌میزی-مذاکره‌ای / تأمین و خرید', description: 'مذاکره با تأمین‌کنندگان، قراردادهای خرید و لجستیک تجاری', riskLevel: 'low' },

  { code: 'HSE-01', name: 'ایمنی و بهداشت', categoryId: 'safety_support', workSetting: 'support', workSettingLabel: 'میدانی-نظارتی / ایمنی و بهداشت کار (HSE)', description: 'ارزیابی ریسک، آموزش ایمنی پرسنل، بازرسی و پیشگیری از حوادث و حریق', riskLevel: 'high' },
  { code: 'HSE-02', name: 'انتظامات', categoryId: 'safety_support', workSetting: 'support', workSettingLabel: 'میدانی-حفاظتی / نگهبانی و کنترل تردد', description: 'حراست فیزیکی، کنترل ورود و خروج کالا و افراد، و گزارش‌دهی دقیق', riskLevel: 'medium' },
  { code: 'SUP-01', name: 'خدمات', categoryId: 'safety_support', workSetting: 'support', workSettingLabel: 'میدانی / پشتیبانی و خدمات عمومی', description: 'پشتیبانی محیطی، نظافت و خدمات عمومی سازمان', riskLevel: 'medium' },
  { code: 'SUP-02', name: 'پشتیبانی و خدمات مشتریان', categoryId: 'safety_support', workSetting: 'support', workSettingLabel: 'پشت‌میزی-ارتباطی / پاسخ‌گویی و پشتیبانی', description: 'رسیدگی به درخواست‌ها و پیگیری امور مشتریان و همکاران', riskLevel: 'low' },
  { code: 'SUP-03', name: 'آشپزخانه', categoryId: 'safety_support', workSetting: 'support', workSettingLabel: 'میدانی / خدمات تغذیه و بهداشت محیط', description: 'آماده‌سازی وعده‌های غذایی و رعایت بهداشت محیط و ایمنی گاز/حرارت', riskLevel: 'high' },
];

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

export function normalizeFaText(s: string): string {
  return String(s ?? '')
    .replace(/\u06BE/g, 'ه')
    .replace(/\u064A/g, 'ی')
    .replace(/\u0643/g, 'ک')
    .replace(/\u200C/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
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

/**
 * Shared central SQLite (WAL) database designed for interoperability across
 * `sycho` (Ravansanj Sanati), `E.Form`, and `fire` on the main Windows Server.
 *
 * Standardized shared tables:
 * - `users`       : privileged admin/evaluator accounts
 * - `workspaces`  : organizational tenants/sites
 * - `work_units`  : canonical organizational units shared by sycho, E.Form, and fire
 * - `personnel`   : canonical personnel & candidate directory shared across all 3 apps
 * - `sessions`    : persistent server bearer sessions
 *
 * App-specific table:
 * - `sycho_results` : psychometric test results referencing `personnel(id)`
 */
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
      PRAGMA busy_timeout = 10000;
    `);

    this.initSchema();
    this.ensureDefaultWorkspace();
    this.migrateLegacyTablesIfNeeded();
    this.migrateLegacyJsonIfNeeded();
    this.seedDefaultWorkUnitsForAllWorkspaces();
  }

  private tableExists(name: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .get(name) as { found?: number } | undefined;
    return Boolean(row?.found);
  }

  private getTableColumns(tableName: string): Set<string> {
    const rows = this.db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
    return new Set(rows.map((r) => String(r.name)));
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

      -- Standardized shared organizational units table (sycho + E.Form + fire)
      CREATE TABLE IF NOT EXISTS work_units (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT 'ws_internal_default',
        code TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL,
        normalized_name TEXT NOT NULL,
        category_id TEXT NOT NULL DEFAULT 'office',
        work_setting TEXT NOT NULL DEFAULT 'desk',
        work_setting_label TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        risk_level TEXT NOT NULL DEFAULT 'medium' CHECK(risk_level IN ('low', 'medium', 'high')),
        is_custom INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        source_app TEXT NOT NULL DEFAULT 'sycho',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(workspace_id, normalized_name),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_work_units_ws ON work_units(workspace_id, is_active);
      CREATE INDEX IF NOT EXISTS idx_work_units_norm ON work_units(workspace_id, normalized_name);

      -- Standardized shared personnel directory table (sycho + E.Form + fire)
      CREATE TABLE IF NOT EXISTS personnel (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT 'ws_internal_default',
        personnel_code TEXT NOT NULL DEFAULT '',
        national_code TEXT NOT NULL DEFAULT '',
        full_name TEXT NOT NULL,
        person_kind TEXT NOT NULL DEFAULT 'employee' CHECK(person_kind IN ('candidate', 'employee')),
        work_unit_id TEXT,
        work_unit_name TEXT NOT NULL DEFAULT '',
        job_title TEXT NOT NULL DEFAULT '',
        mobile TEXT NOT NULL DEFAULT '',
        age TEXT NOT NULL DEFAULT '',
        hire_date TEXT NOT NULL DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 1,
        consent INTEGER NOT NULL DEFAULT 1,
        source_app TEXT NOT NULL DEFAULT 'sycho',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        owner_id TEXT NOT NULL DEFAULT 'internal_admin',
        allowed_emails_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        created_by_uid TEXT NOT NULL DEFAULT '',
        created_by_email TEXT NOT NULL DEFAULT '',
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (work_unit_id) REFERENCES work_units(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_personnel_ws_created ON personnel(workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_personnel_ws_code ON personnel(workspace_id, personnel_code);
      CREATE INDEX IF NOT EXISTS idx_personnel_national_code ON personnel(national_code);
      CREATE INDEX IF NOT EXISTS idx_personnel_work_unit ON personnel(work_unit_id);

      -- App-isolated psychometric results table (prevents collision with E.Form / fire tables)
      CREATE TABLE IF NOT EXISTS sycho_results (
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
        FOREIGN KEY (person_id) REFERENCES personnel(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_sycho_results_ws_date ON sycho_results(workspace_id, date DESC);
      CREATE INDEX IF NOT EXISTS idx_sycho_results_person ON sycho_results(person_id);

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        user_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    `);

    this.ensureSharedTableColumns();
  }

  /**
   * Ensures forward-compatible columns exist even if another app (`E.Form` or `fire`)
   * created `personnel` or `work_units` first with a minimal subset of columns.
   */
  private ensureSharedTableColumns() {
    const personnelCols = this.getTableColumns('personnel');
    const personnelAdditions: Array<[string, string]> = [
      ['workspace_id', "TEXT NOT NULL DEFAULT 'ws_internal_default'"],
      ['personnel_code', "TEXT NOT NULL DEFAULT ''"],
      ['national_code', "TEXT NOT NULL DEFAULT ''"],
      ['full_name', "TEXT NOT NULL DEFAULT ''"],
      ['person_kind', "TEXT NOT NULL DEFAULT 'employee'"],
      ['work_unit_id', 'TEXT'],
      ['work_unit_name', "TEXT NOT NULL DEFAULT ''"],
      ['job_title', "TEXT NOT NULL DEFAULT ''"],
      ['mobile', "TEXT NOT NULL DEFAULT ''"],
      ['age', "TEXT NOT NULL DEFAULT ''"],
      ['hire_date', "TEXT NOT NULL DEFAULT ''"],
      ['is_active', 'INTEGER NOT NULL DEFAULT 1'],
      ['consent', 'INTEGER NOT NULL DEFAULT 1'],
      ['source_app', "TEXT NOT NULL DEFAULT 'sycho'"],
      ['metadata_json', "TEXT NOT NULL DEFAULT '{}'"],
      ['owner_id', "TEXT NOT NULL DEFAULT 'internal_admin'"],
      ['allowed_emails_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['created_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['updated_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['created_by_uid', "TEXT NOT NULL DEFAULT ''"],
      ['created_by_email', "TEXT NOT NULL DEFAULT ''"],
    ];
    for (const [col, def] of personnelAdditions) {
      if (!personnelCols.has(col)) {
        this.db.exec(`ALTER TABLE personnel ADD COLUMN ${col} ${def}`);
      }
    }

    const wuCols = this.getTableColumns('work_units');
    const wuAdditions: Array<[string, string]> = [
      ['workspace_id', "TEXT NOT NULL DEFAULT 'ws_internal_default'"],
      ['code', "TEXT NOT NULL DEFAULT ''"],
      ['name', "TEXT NOT NULL DEFAULT ''"],
      ['normalized_name', "TEXT NOT NULL DEFAULT ''"],
      ['category_id', "TEXT NOT NULL DEFAULT 'office'"],
      ['work_setting', "TEXT NOT NULL DEFAULT 'desk'"],
      ['work_setting_label', "TEXT NOT NULL DEFAULT ''"],
      ['description', "TEXT NOT NULL DEFAULT ''"],
      ['risk_level', "TEXT NOT NULL DEFAULT 'medium'"],
      ['is_custom', 'INTEGER NOT NULL DEFAULT 0'],
      ['is_active', 'INTEGER NOT NULL DEFAULT 1'],
      ['source_app', "TEXT NOT NULL DEFAULT 'sycho'"],
      ['metadata_json', "TEXT NOT NULL DEFAULT '{}'"],
      ['created_at', 'INTEGER NOT NULL DEFAULT 0'],
      ['updated_at', 'INTEGER NOT NULL DEFAULT 0'],
    ];
    for (const [col, def] of wuAdditions) {
      if (!wuCols.has(col)) {
        this.db.exec(`ALTER TABLE work_units ADD COLUMN ${col} ${def}`);
      }
    }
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

  private ensureDefaultWorkspace() {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM workspaces')
      .get() as { cnt: number };
    if (row.cnt === 0) {
      this.createWorkspace(defaultWorkspace());
    }
  }

  /**
   * Migrates rows from legacy `people` / `results` SQLite tables (from v8.0.0)
   * into the standardized `personnel` and `sycho_results` tables.
   */
  private migrateLegacyTablesIfNeeded() {
    const hasLegacyPeople = this.tableExists('people');
    const hasLegacyResults = this.tableExists('results');
    if (!hasLegacyPeople && !hasLegacyResults) return;

    this.runInTransaction(() => {
      if (hasLegacyPeople) {
        const legacyPeople = this.db
          .prepare('SELECT * FROM people')
          .all() as Array<Record<string, unknown>>;
        const insertPersonnel = this.db.prepare(`
          INSERT OR IGNORE INTO personnel
            (id, workspace_id, personnel_code, national_code, full_name, person_kind, work_unit_id, work_unit_name, job_title, mobile, age, hire_date, is_active, consent, source_app, metadata_json, owner_id, allowed_emails_json, created_at, updated_at, created_by_uid, created_by_email)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, '', 1, ?, 'sycho', '{}', ?, ?, ?, ?, ?, ?)
        `);
        for (const p of legacyPeople) {
          const wsId = String(p.workspace_id || 'ws_internal_default');
          const dept = String(p.dept ?? '');
          const unitId = dept ? this.resolveOrCreateWorkUnitIdInternal(wsId, dept) : null;
          const created = Number(p.created || Date.now());
          const code = String(p.code ?? '');
          const nationalCode = /^\d{10}$/.test(code.trim()) ? code.trim() : '';
          insertPersonnel.run(
            String(p.id),
            wsId,
            code,
            nationalCode,
            String(p.name ?? ''),
            p.kind === 'candidate' ? 'candidate' : 'employee',
            unitId,
            dept,
            String(p.job ?? ''),
            String(p.age ?? ''),
            Number(p.consent ?? 1),
            String(p.owner_id || 'internal_admin'),
            String(p.allowed_emails_json || '[]'),
            created,
            created,
            String(p.created_by_uid ?? ''),
            String(p.created_by_email ?? '')
          );
        }
      }

      if (hasLegacyResults) {
        const legacyResults = this.db
          .prepare('SELECT * FROM results')
          .all() as Array<Record<string, unknown>>;
        const insertResult = this.db.prepare(`
          INSERT OR IGNORE INTO sycho_results
            (id, workspace_id, person_id, owner_id, allowed_emails_json, test_id, date, computer_label, recorded_by_uid, recorded_by_email, examiner, answers_json, task_metrics_json, dims_json, flags_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const r of legacyResults) {
          insertResult.run(
            String(r.id),
            String(r.workspace_id),
            String(r.person_id),
            String(r.owner_id || 'internal_admin'),
            String(r.allowed_emails_json || '[]'),
            String(r.test_id),
            Number(r.date || Date.now()),
            String(r.computer_label ?? ''),
            String(r.recorded_by_uid ?? ''),
            String(r.recorded_by_email ?? ''),
            String(r.examiner ?? ''),
            r.answers_json ? String(r.answers_json) : null,
            r.task_metrics_json ? String(r.task_metrics_json) : null,
            String(r.dims_json || '[]'),
            String(r.flags_json || '[]')
          );
        }
        this.db.exec('DROP TABLE IF EXISTS results');
      }

      if (hasLegacyPeople) {
        this.db.exec('DROP TABLE IF EXISTS people');
      }
    });
  }

  private migrateLegacyJsonIfNeeded() {
    const legacyPath = path.join(this.dataDir, 'ravansanj-data.json');
    if (!fs.existsSync(legacyPath)) return;

    const usrCountRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM users')
      .get() as { cnt: number };
    const pplCountRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM personnel')
      .get() as { cnt: number };

    if (usrCountRow.cnt > 0 || pplCountRow.cnt > 0) {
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

        const insertPersonnel = this.db.prepare(`
          INSERT OR IGNORE INTO personnel
            (id, workspace_id, personnel_code, national_code, full_name, person_kind, work_unit_id, work_unit_name, job_title, mobile, age, hire_date, is_active, consent, source_app, metadata_json, owner_id, allowed_emails_json, created_at, updated_at, created_by_uid, created_by_email)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, '', 1, ?, 'sycho', '{}', ?, ?, ?, ?, ?, ?)
        `);
        for (const p of people) {
          if (!p?.id || !p?.workspaceId || !p?.name) continue;
          const dept = p.dept || '';
          const unitId = dept ? this.resolveOrCreateWorkUnitIdInternal(p.workspaceId, dept) : null;
          const created = Number(p.created || Date.now());
          const code = p.code || '';
          const nationalCode = /^\d{10}$/.test(code.trim()) ? code.trim() : '';
          insertPersonnel.run(
            p.id,
            p.workspaceId,
            code,
            nationalCode,
            p.name,
            p.kind === 'candidate' ? 'candidate' : 'employee',
            unitId,
            dept,
            p.job || '',
            p.age || '',
            p.consent === false ? 0 : 1,
            p.ownerId || 'internal_admin',
            JSON.stringify(Array.isArray(p.allowedEmails) ? p.allowedEmails : []),
            created,
            created,
            p.createdByUid || '',
            p.createdByEmail || ''
          );
        }

        const insertResult = this.db.prepare(`
          INSERT OR IGNORE INTO sycho_results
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
      console.log('Migrated legacy JSON store to shared central SQLite database.');
    } catch (err) {
      console.warn('Legacy JSON migration skipped:', err);
    }
  }

  private seedDefaultWorkUnitsForWorkspace(workspaceId: string) {
    const now = Date.now();
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO work_units
        (id, workspace_id, code, name, normalized_name, category_id, work_setting, work_setting_label, description, risk_level, is_custom, is_active, source_app, metadata_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 'sycho', '{}', ?, ?)
    `);
    for (const unit of STANDARD_WORK_UNITS) {
      const id = `wu_${workspaceId}_${unit.code.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
      stmt.run(
        id,
        workspaceId,
        unit.code,
        unit.name,
        normalizeFaText(unit.name),
        unit.categoryId,
        unit.workSetting,
        unit.workSettingLabel,
        unit.description,
        unit.riskLevel,
        now,
        now
      );
    }
  }

  private seedDefaultWorkUnitsForAllWorkspaces() {
    const workspaces = this.getWorkspaces();
    this.runInTransaction(() => {
      for (const ws of workspaces) {
        const row = this.db
          .prepare('SELECT COUNT(*) AS cnt FROM work_units WHERE workspace_id = ?')
          .get(ws.id) as { cnt: number };
        if (row.cnt === 0) {
          this.seedDefaultWorkUnitsForWorkspace(ws.id);
        }
      }
    });
  }

  private resolveOrCreateWorkUnitIdInternal(
    workspaceId: string,
    unitName: string,
    sourceApp = 'sycho'
  ): string | null {
    const cleanName = cleanStr(unitName, 100);
    if (!cleanName) return null;
    const norm = normalizeFaText(cleanName);
    if (!norm) return null;

    const existing = this.db
      .prepare(
        'SELECT id FROM work_units WHERE workspace_id = ? AND normalized_name = ? LIMIT 1'
      )
      .get(workspaceId, norm) as { id: string } | undefined;
    if (existing?.id) return existing.id;

    const now = Date.now();
    const id = makeSafeId('wu');
    this.db
      .prepare(
        `INSERT OR IGNORE INTO work_units
          (id, workspace_id, code, name, normalized_name, category_id, work_setting, work_setting_label, description, risk_level, is_custom, is_active, source_app, metadata_json, created_at, updated_at)
         VALUES (?, ?, '', ?, ?, 'office', 'desk', 'سفارشی', '', 'medium', 1, 1, ?, '{}', ?, ?)`
      )
      .run(id, workspaceId, cleanName, norm, sourceApp, now, now);

    const row = this.db
      .prepare(
        'SELECT id FROM work_units WHERE workspace_id = ? AND normalized_name = ? LIMIT 1'
      )
      .get(workspaceId, norm) as { id: string } | undefined;
    return row?.id || null;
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
    this.runInTransaction(() => {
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
      this.seedDefaultWorkUnitsForWorkspace(ws.id);
    });
  }

  updateWorkspaceMeta(wsId: string, org: string, examiner: string): void {
    this.db
      .prepare('UPDATE workspaces SET org = ?, examiner = ? WHERE id = ?')
      .run(org, examiner, wsId);
  }

  // --- Shared Work Units (`work_units`) ---

  private mapWorkUnitRow(r: Record<string, unknown>): StoredWorkUnit {
    const risk = String(r.risk_level ?? 'medium');
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id ?? 'ws_internal_default'),
      code: String(r.code ?? ''),
      name: String(r.name ?? ''),
      normalizedName: String(r.normalized_name ?? ''),
      categoryId: String(r.category_id ?? 'office'),
      workSetting: String(r.work_setting ?? 'desk'),
      workSettingLabel: String(r.work_setting_label ?? ''),
      description: String(r.description ?? ''),
      riskLevel: risk === 'low' || risk === 'high' ? risk : 'medium',
      isCustom: Boolean(Number(r.is_custom)),
      isActive: Boolean(Number(r.is_active ?? 1)),
      sourceApp: String(r.source_app ?? 'sycho'),
      metadata: parseJsonObject(r.metadata_json) || {},
      createdAt: Number(r.created_at ?? 0),
      updatedAt: Number(r.updated_at ?? 0),
    };
  }

  getWorkUnits(wsId = 'ws_internal_default', includeInactive = false): StoredWorkUnit[] {
    const sql = includeInactive
      ? 'SELECT * FROM work_units WHERE workspace_id = ? ORDER BY is_custom ASC, name ASC'
      : 'SELECT * FROM work_units WHERE workspace_id = ? AND is_active = 1 ORDER BY is_custom ASC, name ASC';
    const rows = this.db.prepare(sql).all(wsId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapWorkUnitRow(r));
  }

  upsertWorkUnit(input: {
    workspaceId?: string;
    code?: string;
    name: string;
    categoryId?: string;
    workSetting?: string;
    workSettingLabel?: string;
    description?: string;
    riskLevel?: 'low' | 'medium' | 'high';
    isCustom?: boolean;
    sourceApp?: string;
    metadata?: Record<string, unknown>;
  }): StoredWorkUnit {
    const wsId = cleanStr(input.workspaceId, 128) || 'ws_internal_default';
    const name = cleanStr(input.name, 100);
    const norm = normalizeFaText(name);
    const now = Date.now();
    const existing = this.db
      .prepare('SELECT * FROM work_units WHERE workspace_id = ? AND normalized_name = ? LIMIT 1')
      .get(wsId, norm) as Record<string, unknown> | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE work_units
           SET code = ?, name = ?, category_id = ?, work_setting = ?, work_setting_label = ?, description = ?, risk_level = ?, is_active = 1, metadata_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          cleanStr(input.code, 40) || String(existing.code ?? ''),
          name,
          cleanStr(input.categoryId, 40) || String(existing.category_id ?? 'office'),
          cleanStr(input.workSetting, 40) || String(existing.work_setting ?? 'desk'),
          cleanStr(input.workSettingLabel, 120) || String(existing.work_setting_label ?? ''),
          cleanStr(input.description, 400) || String(existing.description ?? ''),
          input.riskLevel || String(existing.risk_level ?? 'medium'),
          JSON.stringify(input.metadata || parseJsonObject(existing.metadata_json) || {}),
          now,
          String(existing.id)
        );
      const updated = this.db
        .prepare('SELECT * FROM work_units WHERE id = ? LIMIT 1')
        .get(String(existing.id)) as Record<string, unknown>;
      return this.mapWorkUnitRow(updated);
    }

    const id = makeSafeId('wu');
    this.db
      .prepare(
        `INSERT INTO work_units
          (id, workspace_id, code, name, normalized_name, category_id, work_setting, work_setting_label, description, risk_level, is_custom, is_active, source_app, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
      )
      .run(
        id,
        wsId,
        cleanStr(input.code, 40),
        name,
        norm,
        cleanStr(input.categoryId, 40) || 'office',
        cleanStr(input.workSetting, 40) || 'desk',
        cleanStr(input.workSettingLabel, 120) || 'سفارشی',
        cleanStr(input.description, 400),
        input.riskLevel || 'medium',
        input.isCustom === false ? 0 : 1,
        cleanStr(input.sourceApp, 32) || 'sycho',
        JSON.stringify(input.metadata || {}),
        now,
        now
      );
    const created = this.db
      .prepare('SELECT * FROM work_units WHERE id = ? LIMIT 1')
      .get(id) as Record<string, unknown>;
    return this.mapWorkUnitRow(created);
  }

  deleteWorkUnit(wsId: string, unitId: string): boolean {
    const info = this.db
      .prepare('UPDATE work_units SET is_active = 0, updated_at = ? WHERE workspace_id = ? AND id = ?')
      .run(Date.now(), wsId, unitId);
    return Number(info.changes) > 0;
  }

  // --- Shared Personnel (`personnel`) ---

  private mapPersonRow(r: Record<string, unknown>): StoredPerson {
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id ?? 'ws_internal_default'),
      ownerId: String(r.owner_id ?? 'internal_admin'),
      allowedEmails: parseJsonArray<string>(r.allowed_emails_json),
      name: String(r.full_name ?? ''),
      code: String(r.personnel_code ?? ''),
      nationalCode: String(r.national_code ?? ''),
      kind: r.person_kind === 'candidate' ? 'candidate' : 'employee',
      workUnitId: r.work_unit_id ? String(r.work_unit_id) : null,
      dept: String(r.work_unit_name ?? ''),
      job: String(r.job_title ?? ''),
      mobile: String(r.mobile ?? ''),
      age: String(r.age ?? ''),
      hireDate: String(r.hire_date ?? ''),
      isActive: Boolean(Number(r.is_active ?? 1)),
      consent: Boolean(Number(r.consent ?? 1)),
      sourceApp: String(r.source_app ?? 'sycho'),
      metadata: parseJsonObject(r.metadata_json) || {},
      created: Number(r.created_at ?? 0),
      updatedAt: Number(r.updated_at ?? 0),
      createdByUid: String(r.created_by_uid ?? ''),
      createdByEmail: String(r.created_by_email ?? ''),
    };
  }

  getPeopleByWorkspace(wsId: string): StoredPerson[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM personnel WHERE workspace_id = ? AND is_active = 1 ORDER BY created_at DESC'
      )
      .all(wsId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapPersonRow(r));
  }

  getPersonById(wsId: string, personId: string): StoredPerson | null {
    const r = this.db
      .prepare(
        'SELECT * FROM personnel WHERE workspace_id = ? AND id = ? AND is_active = 1 LIMIT 1'
      )
      .get(wsId, personId) as Record<string, unknown> | undefined;
    return r ? this.mapPersonRow(r) : null;
  }

  findAnyPersonByCode(identifier: string): StoredPerson | null {
    const r = this.db
      .prepare(
        `SELECT * FROM personnel
         WHERE is_active = 1
           AND (TRIM(personnel_code) = ? OR (national_code != '' AND TRIM(national_code) = ?))
         LIMIT 1`
      )
      .get(identifier, identifier) as Record<string, unknown> | undefined;
    return r ? this.mapPersonRow(r) : null;
  }

  createPerson(p: StoredPerson): void {
    this.runInTransaction(() => {
      const workUnitId =
        p.workUnitId ||
        (p.dept ? this.resolveOrCreateWorkUnitIdInternal(p.workspaceId, p.dept, p.sourceApp || 'sycho') : null);
      const nationalCode =
        p.nationalCode || (/^\d{10}$/.test(p.code.trim()) ? p.code.trim() : '');
      const now = p.created || Date.now();

      this.db
        .prepare(
          `INSERT INTO personnel
            (id, workspace_id, personnel_code, national_code, full_name, person_kind, work_unit_id, work_unit_name, job_title, mobile, age, hire_date, is_active, consent, source_app, metadata_json, owner_id, allowed_emails_json, created_at, updated_at, created_by_uid, created_by_email)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          p.id,
          p.workspaceId,
          p.code,
          nationalCode,
          p.name,
          p.kind,
          workUnitId,
          p.dept,
          p.job,
          p.mobile || '',
          p.age,
          p.hireDate || '',
          p.consent ? 1 : 0,
          p.sourceApp || 'sycho',
          JSON.stringify(p.metadata || {}),
          p.ownerId,
          JSON.stringify(p.allowedEmails),
          now,
          now,
          p.createdByUid,
          p.createdByEmail
        );
    });
  }

  batchCreatePeople(
    ws: StoredWorkspace,
    items: unknown[],
    createdByUid: string,
    createdByEmail: string
  ): number {
    return this.runInTransaction(() => {
      const codeRows = this.db
        .prepare(
          "SELECT personnel_code FROM personnel WHERE workspace_id = ? AND is_active = 1 AND personnel_code != ''"
        )
        .all(ws.id) as Array<{ personnel_code: string }>;
      const existingCodes = new Set(codeRows.map((r) => r.personnel_code.trim()));

      const stmt = this.db.prepare(
        `INSERT INTO personnel
          (id, workspace_id, personnel_code, national_code, full_name, person_kind, work_unit_id, work_unit_name, job_title, mobile, age, hire_date, is_active, consent, source_app, metadata_json, owner_id, allowed_emails_json, created_at, updated_at, created_by_uid, created_by_email)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, '', 1, 1, 'sycho', '{}', ?, ?, ?, ?, ?, ?)`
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

        const dept = cleanStr(it.dept, 100);
        const workUnitId = dept ? this.resolveOrCreateWorkUnitIdInternal(ws.id, dept) : null;
        const nationalCode =
          cleanStr(it.nationalCode, 20) || (/^\d{10}$/.test(code) ? code : '');
        const ts = baseTs - i;

        stmt.run(
          `${makeSafeId('p')}_${i}`,
          ws.id,
          code,
          nationalCode,
          name,
          it.kind === 'candidate' ? 'candidate' : 'employee',
          workUnitId,
          dept,
          cleanStr(it.job, 100),
          cleanStr(it.age, 10),
          ws.ownerId,
          allowedJson,
          ts,
          ts,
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
      nationalCode?: string;
      mobile?: string;
      hireDate?: string;
    }
  ): boolean {
    return this.runInTransaction(() => {
      const workUnitId = fields.dept
        ? this.resolveOrCreateWorkUnitIdInternal(wsId, fields.dept)
        : null;
      const nationalCode =
        fields.nationalCode !== undefined
          ? fields.nationalCode
          : /^\d{10}$/.test(fields.code.trim())
            ? fields.code.trim()
            : '';

      const info = this.db
        .prepare(
          `UPDATE personnel
           SET full_name = ?, personnel_code = ?, national_code = COALESCE(NULLIF(?, ''), national_code),
               person_kind = ?, work_unit_id = ?, work_unit_name = ?, job_title = ?, age = ?,
               mobile = COALESCE(?, mobile), hire_date = COALESCE(?, hire_date), updated_at = ?
           WHERE workspace_id = ? AND id = ?`
        )
        .run(
          fields.name,
          fields.code,
          nationalCode,
          fields.kind,
          workUnitId,
          fields.dept,
          fields.job,
          fields.age,
          fields.mobile ?? null,
          fields.hireDate ?? null,
          Date.now(),
          wsId,
          personId
        );
      return Number(info.changes) > 0;
    });
  }

  deletePerson(wsId: string, personId: string): void {
    this.runInTransaction(() => {
      this.db
        .prepare('DELETE FROM sycho_results WHERE workspace_id = ? AND person_id = ?')
        .run(wsId, personId);
      this.db
        .prepare('DELETE FROM personnel WHERE workspace_id = ? AND id = ?')
        .run(wsId, personId);
    });
  }

  // --- Psychometric Results (`sycho_results`) ---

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
      .prepare('SELECT * FROM sycho_results WHERE workspace_id = ? ORDER BY date DESC')
      .all(wsId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapResultRow(r));
  }

  createResult(r: StoredResult): void {
    this.db
      .prepare(
        `INSERT INTO sycho_results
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
      .prepare('DELETE FROM sycho_results WHERE workspace_id = ? AND id = ?')
      .run(wsId, resultId);
  }

  wipeWorkspace(wsId: string): void {
    this.runInTransaction(() => {
      this.db.prepare('DELETE FROM sycho_results WHERE workspace_id = ?').run(wsId);
      this.db.prepare('DELETE FROM personnel WHERE workspace_id = ?').run(wsId);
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
        this.db.prepare('DELETE FROM sycho_results WHERE workspace_id = ?').run(ws.id);
        this.db.prepare('DELETE FROM personnel WHERE workspace_id = ?').run(ws.id);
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
        .prepare('SELECT id FROM personnel WHERE workspace_id = ?')
        .all(ws.id) as Array<{ id: string }>;
      const existingIds = new Set(idRows.map((r) => r.id));

      const insertPersonnel = this.db.prepare(
        `INSERT INTO personnel
          (id, workspace_id, personnel_code, national_code, full_name, person_kind, work_unit_id, work_unit_name, job_title, mobile, age, hire_date, is_active, consent, source_app, metadata_json, owner_id, allowed_emails_json, created_at, updated_at, created_by_uid, created_by_email)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, '', 1, 1, 'sycho', '{}', ?, ?, ?, ?, ?, ?)`
      );
      const insertResult = this.db.prepare(
        `INSERT OR IGNORE INTO sycho_results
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

        const code = cleanStr(rawP.code, 40);
        const dept = cleanStr(rawP.dept, 100);
        const workUnitId = dept ? this.resolveOrCreateWorkUnitIdInternal(ws.id, dept) : null;
        const nationalCode = /^\d{10}$/.test(code) ? code : '';
        const created = Number(rawP.created || Date.now());

        insertPersonnel.run(
          pid,
          ws.id,
          code,
          nationalCode,
          cleanStr(rawP.name, 120),
          rawP.kind === 'employee' ? 'employee' : 'candidate',
          workUnitId,
          dept,
          cleanStr(rawP.job, 100),
          cleanStr(rawP.age, 10),
          ws.ownerId,
          allowedJson,
          created,
          created,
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
    schema: string;
    workspaces: number;
    workUnits: number;
    personnel: number;
    results: number;
  } {
    const ws = this.db.prepare('SELECT COUNT(*) AS c FROM workspaces').get() as { c: number };
    const wu = this.db
      .prepare('SELECT COUNT(*) AS c FROM work_units WHERE is_active = 1')
      .get() as { c: number };
    const ppl = this.db
      .prepare('SELECT COUNT(*) AS c FROM personnel WHERE is_active = 1')
      .get() as { c: number };
    const res = this.db.prepare('SELECT COUNT(*) AS c FROM sycho_results').get() as { c: number };
    return {
      database: 'sqlite-wal',
      schema: 'shared-v1 (personnel, work_units, sycho_results)',
      workspaces: Number(ws.c || 0),
      workUnits: Number(wu.c || 0),
      personnel: Number(ppl.c || 0),
      results: Number(res.c || 0),
    };
  }

  backupTo(destinationPath: string): void {
    const dir = path.dirname(destinationPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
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
