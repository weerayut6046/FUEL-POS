/**
 * สำรองข้อมูล
 *
 *   node dist/scripts/backup.js             สำรองครั้งเดียว
 *   node dist/scripts/backup.js --daemon    สำรองทุกวันเวลา BACKUP_HOUR (ใช้ใน docker compose)
 *   node dist/scripts/backup.js --drill     ซ้อมกู้ไฟล์ล่าสุด (กู้ลงฐานชั่วคราว นับแถวเทียบ แล้วลบทิ้ง)
 *
 * ตัวแปร: BACKUP_DATABASE_URL (บทบาท fuel_owner) · BACKUP_DIR · BACKUP_KEEP_DAYS · BACKUP_HOUR
 *         ถ้าตั้ง S3_BUCKET จะอัปโหลดขึ้น S3 ที่ BACKUP_S3_PREFIX ด้วย (ปิดด้วย BACKUP_TO_S3=false)
 */
import { S3Bucket, s3SettingsFromEnv } from '../src/common/s3.js';
import { latestBackup, msUntilHour, restoreDrill, runBackup } from '../src/ops/backup.js';

const databaseUrl =
  process.env.BACKUP_DATABASE_URL ??
  process.env.MIGRATION_DATABASE_URL ??
  'postgres://fuel_owner:fuel_owner@localhost:5432/fuel_saas';
const dir = process.env.BACKUP_DIR ?? './data/backups';
const keepDays = Number(process.env.BACKUP_KEEP_DAYS ?? '14');
const hour = Number(process.env.BACKUP_HOUR ?? '3');
const s3Settings = process.env.BACKUP_TO_S3 === 'false' ? null : s3SettingsFromEnv();
const s3 = s3Settings ? { bucket: new S3Bucket(s3Settings), prefix: process.env.BACKUP_S3_PREFIX ?? 'backups/' } : null;

const log = (msg: string) => console.log(`[${new Date().toISOString()}] ${msg}`);

async function backupOnce(): Promise<void> {
  const r = await runBackup({ databaseUrl, dir, keepDays, s3 });
  log(`สำรองข้อมูลแล้ว ${r.file} (${(r.bytes / 1024).toFixed(0)} KB, sha256 ${r.sha256.slice(0, 12)}…)`);
  if (r.s3Key) log(`อัปโหลดขึ้น S3: ${r.s3Key}`);
  if (r.prunedLocal.length || r.prunedS3.length) {
    log(`ลบไฟล์เก่ากว่า ${keepDays} วัน: ในเครื่อง ${r.prunedLocal.length} · S3 ${r.prunedS3.length}`);
  }
}

async function drill(): Promise<void> {
  const file = await latestBackup({ dir, s3 });
  if (!file) throw new Error('ยังไม่มีไฟล์สำรอง');
  log(`ซ้อมกู้จาก ${file}`);
  const r = await restoreDrill(databaseUrl, file);
  for (const t of r.tables) log(`  ${t.table.padEnd(18)} ฐานจริง ${String(t.live).padStart(7)} · กู้ได้ ${String(t.restored).padStart(7)}`);
  log(r.ok ? `ซ้อมกู้สำเร็จ (${r.seconds} วินาที)` : 'ซ้อมกู้ไม่ผ่าน — ตรวจไฟล์สำรอง');
  if (!r.ok) process.exitCode = 1;
}

async function daemon(): Promise<void> {
  log(`เริ่มงานสำรองข้อมูลทุกวันเวลา ${String(hour).padStart(2, '0')}:00 (${Intl.DateTimeFormat().resolvedOptions().timeZone}) เก็บ ${keepDays} วัน${s3 ? ' + S3' : ''}`);
  // สำรองทันทีตอนเริ่มถ้ายังไม่มีไฟล์ในเครื่อง
  if (!(await latestBackup({ dir, s3: null }))) await backupOnce().catch((e: Error) => log(`สำรองไม่สำเร็จ: ${e.message}`));
  for (;;) {
    await new Promise((r) => setTimeout(r, msUntilHour(hour)));
    // ลองใหม่สูงสุด 3 ครั้ง ห่างกัน 10 นาที
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await backupOnce();
        break;
      } catch (e) {
        log(`สำรองไม่สำเร็จ (ครั้งที่ ${attempt}): ${(e as Error).message}`);
        if (attempt < 3) await new Promise((r) => setTimeout(r, 600_000));
      }
    }
  }
}

const mode = process.argv[2];
(mode === '--daemon' ? daemon() : mode === '--drill' ? drill() : backupOnce()).catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
