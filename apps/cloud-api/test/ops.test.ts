/**
 * งานดูแลระบบสำหรับใช้จริง: สำรองข้อมูล ซ้อมกู้ และเก็บรูปบน S3
 * ส่วน S3 รันเมื่อตั้ง TEST_S3_ENDPOINT (เช่น S3 mock ใน CI) ไม่ตั้งก็ข้าม
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';

import { createApp } from '../src/app.js';
import { S3Bucket } from '../src/common/s3.js';
import { latestBackup, msUntilHour, restoreDrill, runBackup } from '../src/ops/backup.js';
import { S3PhotoStorage } from '../src/photos/photos.js';
import { FakeLine, Harness, id, OWNER_URL, setupTenant, startHarness, TestApi, testConfig } from './helpers.js';

const S3_ENDPOINT = process.env.TEST_S3_ENDPOINT;
const s3Bucket = S3_ENDPOINT
  ? new S3Bucket({
      bucket: process.env.TEST_S3_BUCKET ?? 'fuel-test',
      region: 'us-east-1',
      endpoint: S3_ENDPOINT,
      accessKeyId: 'test',
      secretAccessKey: 'test',
      forcePathStyle: true,
      sse: null,
    })
  : null;

let h: Harness;

before(async () => {
  h = await startHarness();
  const t = await setupTenant(h.api, h.db, 'ops');
  await h.api.post(`/tanks/${t.tanks.b7}/dips`, { id: id(), businessDate: '2026-11-20', levelMm: '500' }, t.staffToken);
});

after(async () => {
  await h?.close();
});

describe('สำรองข้อมูลและซ้อมกู้', () => {
  test('สำรองด้วย pg_dump แล้วกู้ลงฐานชั่วคราวได้ข้อมูลครบ', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fuel-backup-'));
    const r = await runBackup({ databaseUrl: OWNER_URL, dir, keepDays: 14 });
    assert.ok(r.bytes > 10_000, `ไฟล์เล็กผิดปกติ ${r.bytes}`);
    assert.match(await readFile(`${r.file}.sha256`, 'utf8'), new RegExp(r.sha256));

    const drill = await restoreDrill(OWNER_URL, r.file);
    assert.ok(drill.ok, JSON.stringify(drill.tables));
    const users = drill.tables.find((t) => t.table === 'users')!;
    assert.ok(users.restored >= 4);
    assert.equal(users.restored, users.live);
    assert.equal(drill.tables.find((t) => t.table === 'tank_dips')!.restored, 1);
  });

  test('ลบไฟล์สำรองที่เก่ากว่ากำหนด', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fuel-backup-'));
    const old = join(dir, 'fuel_saas-20200101T000000Z.dump');
    await writeFile(old, 'old');
    const past = new Date('2020-01-01T00:00:00Z');
    await utimes(old, past, past);
    await writeFile(join(dir, 'ไฟล์อื่น.txt'), 'keep');
    const r = await runBackup({ databaseUrl: OWNER_URL, dir, keepDays: 14 });
    assert.deepEqual(r.prunedLocal, ['fuel_saas-20200101T000000Z.dump']);
    const files = await readdir(dir);
    assert.ok(files.includes('ไฟล์อื่น.txt'));
    assert.equal(files.filter((f) => f.endsWith('.dump')).length, 1);
  });

  test('คำนวณเวลาถึงรอบสำรองถัดไป', () => {
    const now = new Date(2026, 10, 29, 2, 30, 0);
    assert.equal(msUntilHour(3, now), 30 * 60_000);
    assert.equal(msUntilHour(2, now), 23.5 * 3_600_000);
  });
});

describe('เก็บไฟล์บน S3', { skip: !s3Bucket && 'ไม่ได้ตั้ง TEST_S3_ENDPOINT' }, () => {
  test('ไฟล์สำรองอัปโหลดขึ้น S3 และดึงกลับมาซ้อมกู้ได้', async () => {
    const prefix = `backups-${Date.now()}/`;
    const dir = await mkdtemp(join(tmpdir(), 'fuel-backup-'));
    const r = await runBackup({ databaseUrl: OWNER_URL, dir, keepDays: 14, s3: { bucket: s3Bucket!, prefix } });
    assert.ok(r.s3Key?.startsWith(prefix));
    const listed = await s3Bucket!.list(prefix);
    assert.equal(listed.length, 1);

    // เครื่องใหม่ไม่มีไฟล์ในเครื่อง → ดึงจาก S3
    const emptyDir = await mkdtemp(join(tmpdir(), 'fuel-restore-'));
    const file = await latestBackup({ dir: emptyDir, s3: { bucket: s3Bucket!, prefix } });
    assert.ok(file);
    assert.deepEqual(await readFile(file), await readFile(r.file));
    assert.ok((await restoreDrill(OWNER_URL, file)).ok);
  });

  test('รูปมิเตอร์เก็บบน S3 แยกโฟลเดอร์ตามลูกค้า และดาวน์โหลดผ่าน API ได้', async () => {
    const storage = new S3PhotoStorage(s3Bucket!, `photos-${Date.now()}/`);
    const app = await createApp(testConfig(), { db: h.db, lineClient: new FakeLine(), storage });
    try {
      const api = new TestApi(app);
      const token = await api.login('ops', 'somchai', '1234');
      const photoId = id();
      const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6, 5]);
      const up = await api.call('PUT', `/photos/${photoId}`, { token, raw: bytes, headers: { 'content-type': 'image/jpeg' } });
      assert.equal(up.status, 200, JSON.stringify(up.body));
      const down = await app.getHttpAdapter().getInstance().inject({
        method: 'GET',
        url: `/api/v1/photos/${photoId}`,
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(down.statusCode, 200);
      assert.deepEqual(down.rawPayload, bytes);
      const me = await api.get('/auth/me', token);
      const keys = (await s3Bucket!.list('photos-')).map((o) => o.key);
      assert.ok(keys.some((k) => k.includes(`/${me.body.tenant.id}/`) && k.endsWith(`${photoId}.jpg`)), keys.join(','));
    } finally {
      await app.close();
    }
  });
});
