/**
 * สำรองข้อมูลและซ้อมกู้ข้อมูล
 *
 * - สำรอง: pg_dump (รูปแบบ custom บีบอัดในตัว) → เก็บในเครื่อง และอัปโหลดขึ้น S3 (ถ้าตั้งค่า)
 *   ต้องใช้บทบาทเจ้าของตาราง (fuel_owner) — ถ้าใช้ fuel_app จะได้ไฟล์ว่างเพราะ RLS
 * - ลบไฟล์สำรองที่เก่ากว่า BACKUP_KEEP_DAYS ทั้งในเครื่องและบน S3
 * - ซ้อมกู้: กู้ไฟล์ล่าสุดลงฐานข้อมูลชั่วคราว นับแถวเทียบกับฐานจริง แล้วลบฐานชั่วคราวทิ้ง
 *   (ไฟล์สำรองที่ไม่เคยลองกู้ = ยังไม่รู้ว่าใช้ได้จริง)
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import pg from 'pg';

import type { S3Bucket } from '../common/s3.js';

const run = promisify(execFile);

export interface BackupOptions {
  /** ต่อด้วยบทบาท fuel_owner */
  databaseUrl: string;
  dir: string;
  keepDays: number;
  s3?: { bucket: S3Bucket; prefix: string } | null;
  now?: Date;
}

export interface BackupResult {
  file: string;
  bytes: number;
  sha256: string;
  s3Key: string | null;
  prunedLocal: string[];
  prunedS3: string[];
}

/** แยก URL เป็นตัวแปร PG* — ไม่ส่งรหัสผ่านทาง argument (มองเห็นได้ใน ps) */
export function pgEnv(url: string): NodeJS.ProcessEnv {
  const u = new URL(url);
  return {
    ...process.env,
    PGHOST: u.hostname,
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
}

const NAME_RE = /^fuel_saas-(\d{8}T\d{6}Z)\.dump$/;

function stamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export async function runBackup(opts: BackupOptions): Promise<BackupResult> {
  const now = opts.now ?? new Date();
  await mkdir(opts.dir, { recursive: true });
  const name = `fuel_saas-${stamp(now)}.dump`;
  const file = join(opts.dir, name);
  await run('pg_dump', ['--format=custom', '--compress=6', '--no-owner', '--file', file], {
    env: pgEnv(opts.databaseUrl),
    maxBuffer: 16 * 1024 * 1024,
  });
  const data = await readFile(file);
  const sha256 = createHash('sha256').update(data).digest('hex');
  await writeFile(`${file}.sha256`, `${sha256}  ${name}\n`);

  let s3Key: string | null = null;
  if (opts.s3) {
    s3Key = `${opts.s3.prefix}${name}`;
    await opts.s3.bucket.put(s3Key, data, 'application/octet-stream');
  }

  // ลบของเก่า
  const cutoff = now.getTime() - opts.keepDays * 86_400_000;
  const prunedLocal: string[] = [];
  for (const f of await readdir(opts.dir)) {
    const m = NAME_RE.exec(f);
    if (!m) continue;
    if ((await stat(join(opts.dir, f))).mtimeMs < cutoff) {
      await rm(join(opts.dir, f), { force: true });
      await rm(join(opts.dir, `${f}.sha256`), { force: true });
      prunedLocal.push(f);
    }
  }
  const prunedS3: string[] = [];
  if (opts.s3) {
    const old = (await opts.s3.bucket.list(opts.s3.prefix)).filter(
      (o) => NAME_RE.test(o.key.slice(opts.s3!.prefix.length)) && o.lastModified && o.lastModified.getTime() < cutoff,
    );
    await opts.s3.bucket.delete(old.map((o) => o.key));
    prunedS3.push(...old.map((o) => o.key));
  }
  return { file, bytes: data.length, sha256, s3Key, prunedLocal, prunedS3 };
}

/** ไฟล์สำรองล่าสุด — ดูในเครื่องก่อน ถ้าไม่มีดึงจาก S3 */
export async function latestBackup(opts: Pick<BackupOptions, 'dir' | 's3'>): Promise<string | null> {
  await mkdir(opts.dir, { recursive: true });
  const local = (await readdir(opts.dir)).filter((f) => NAME_RE.test(f)).sort();
  if (local.length) return join(opts.dir, local.at(-1)!);
  if (!opts.s3) return null;
  const remote = (await opts.s3.bucket.list(opts.s3.prefix)).filter((o) => NAME_RE.test(o.key.slice(opts.s3!.prefix.length)));
  const last = remote.at(-1);
  if (!last) return null;
  const file = join(opts.dir, last.key.slice(opts.s3.prefix.length));
  await writeFile(file, await opts.s3.bucket.get(last.key));
  return file;
}

/** ตารางที่ใช้นับเทียบตอนซ้อมกู้ */
const CHECK_TABLES = [
  'tenants',
  'users',
  'branches',
  'nozzles',
  'tanks',
  'shifts',
  'meter_readings',
  'shift_collections',
  'tank_dips',
  'fuel_deliveries',
  'photos',
  'audit_log',
];

export interface DrillResult {
  file: string;
  ok: boolean;
  tables: { table: string; live: number; restored: number }[];
  seconds: number;
}

/**
 * ซ้อมกู้ข้อมูล: สร้างฐานชั่วคราว → pg_restore → นับแถวเทียบ → ลบฐานชั่วคราว
 * ฐานจริงอาจมีแถวเพิ่มหลังเวลาสำรอง จึงถือว่าผ่านเมื่อ ที่กู้ได้ ≤ ฐานจริง และไม่ว่างถ้าฐานจริงมีข้อมูล
 */
export async function restoreDrill(databaseUrl: string, file: string): Promise<DrillResult> {
  const started = Date.now();
  const scratch = `fuel_restore_check_${process.pid}`;
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${scratch}`);
    await admin.query(`CREATE DATABASE ${scratch}`);
    const env = { ...pgEnv(databaseUrl), PGDATABASE: scratch };
    await run('pg_restore', ['--no-owner', '--exit-on-error', '--dbname', scratch, file], { env, maxBuffer: 16 * 1024 * 1024 });

    const restoredUrl = new URL(databaseUrl);
    restoredUrl.pathname = `/${scratch}`;
    const restored = new pg.Client({ connectionString: restoredUrl.toString() });
    await restored.connect();
    const tables: DrillResult['tables'] = [];
    try {
      for (const t of CHECK_TABLES) {
        const live = Number((await admin.query(`SELECT count(*) FROM ${t}`)).rows[0].count);
        const got = Number((await restored.query(`SELECT count(*) FROM ${t}`)).rows[0].count);
        tables.push({ table: t, live, restored: got });
      }
    } finally {
      await restored.end();
    }
    const ok = tables.every((t) => t.restored <= t.live && (t.live === 0 || t.restored > 0));
    return { file, ok, tables, seconds: Math.round((Date.now() - started) / 100) / 10 };
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${scratch}`).catch(() => undefined);
    await admin.end();
  }
}

/** มิลลิวินาทีถึงเวลาสำรองครั้งถัดไป (ชั่วโมงตามเวลาเครื่อง/TZ) */
export function msUntilHour(hour: number, now = new Date()): number {
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}
