/**
 * ค่าตั้งระบบ อ่านจากตัวแปรสภาพแวดล้อม (environment variables)
 *
 * DATABASE_URL           ต่อด้วยบทบาท fuel_app (ไม่ใช่เจ้าของตาราง → RLS มีผล)
 * MIGRATION_DATABASE_URL ต่อด้วยบทบาท fuel_owner ใช้รัน migration เท่านั้น
 */

import { randomBytes } from 'node:crypto';

import { S3Settings, s3SettingsFromEnv } from './common/s3.js';

export interface AppConfig {
  port: number;
  host: string;
  databaseUrl: string;
  /** local = ดิสก์ (PHOTO_DIR) · s3 = object storage (S3_*) */
  photoStorage: 'local' | 's3';
  photoDir: string;
  photoS3Prefix: string;
  s3: S3Settings | null;
  /** อายุ token เข้าสู่ระบบ (วัน) — ยาวพอให้แอปหน้าลานใช้ออฟไลน์ได้ข้ามวัน */
  sessionDays: number;
  corsOrigins: string[] | true;
  line: {
    channelAccessToken: string | null;
    channelSecret: string | null;
  };
  /** กุญแจเซ็นลิงก์พิมพ์เอกสาร (ตั้ง PRINT_SECRET เมื่อรันหลายเครื่อง ไม่งั้นสุ่มใหม่ทุกครั้งที่เริ่ม) */
  printSecret: string;
  /** รอบการทำงานของ worker ส่งแจ้งเตือน (มิลลิวินาที) — 0 = ไม่เริ่ม worker */
  notifyIntervalMs: number;
}

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v !== undefined && v !== '') return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`ต้องตั้งค่าตัวแปร ${name}`);
}

export function loadConfig(): AppConfig {
  const cors = env('CORS_ORIGINS', '*');
  return {
    port: Number(env('PORT', '8080')),
    host: env('HOST', '0.0.0.0'),
    databaseUrl: env('DATABASE_URL', 'postgres://fuel_app:fuel_app@localhost:5432/fuel_saas'),
    photoStorage: env('PHOTO_STORAGE', 'local') === 's3' ? 's3' : 'local',
    photoDir: env('PHOTO_DIR', './data/photos'),
    photoS3Prefix: env('PHOTO_S3_PREFIX', 'photos/'),
    s3: s3SettingsFromEnv(),
    sessionDays: Number(env('SESSION_DAYS', '30')),
    corsOrigins: cors === '*' ? true : cors.split(',').map((s) => s.trim()),
    line: {
      channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN || null,
      channelSecret: process.env.LINE_CHANNEL_SECRET || null,
    },
    printSecret: process.env.PRINT_SECRET || randomBytes(32).toString('hex'),
    notifyIntervalMs: Number(env('NOTIFY_INTERVAL_MS', '15000')),
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
