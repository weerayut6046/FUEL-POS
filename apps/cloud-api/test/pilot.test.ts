/**
 * รายงานผลการใช้ระบบของปั๊มนำร่อง: ก่อน (ตัวเลขจากสมุด) vs หลัง (จากระบบ) + ด่าน 2
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { closingStreak, compare } from '../src/reports/pilot-calc.js';
import { Harness, id, setupTenant, startHarness, TenantFixture } from './helpers.js';

let h: Harness;
let T: TenantFixture;
let B: TenantFixture;

/** ปิดกะหนึ่งวัน: หัว 1A ขาย 100 ลิตร (3,244.00 บาท) ส่งเงิน = ควรได้ + diff */
async function day(date: string, open: number, diffSatang: number, opts: { approve?: boolean; correct?: boolean } = {}) {
  const { api } = h;
  const shiftId = id();
  let r = await api.post(`/branches/${T.branchId}/shifts`, { id: shiftId, businessDate: date, shiftNo: 1 }, T.staffToken);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const deviceAt = new Date(Date.now() - 15 * 60_000).toISOString(); // เริ่มจดปลายกะ 15 นาทีก่อนส่ง
  for (const [n, o, c] of [
    ['n1', open, open + 100],
    ['n2', 2000, 2000],
    ['n3', 3000, 3000],
  ] as const) {
    r = await api.post(`/shifts/${shiftId}/readings`, { id: id(), nozzleId: T.nozzles[n], kind: 'open', reading: String(o) }, T.staffToken);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    r = await api.post(`/shifts/${shiftId}/readings`, { id: id(), nozzleId: T.nozzles[n], kind: 'close', reading: String(c), deviceAt }, T.staffToken);
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  // หัว 2A เป็นของสมศรี แต่ไม่มียอดขาย → เงินทั้งหมดอยู่ที่สมชาย
  if (opts.correct) {
    const first = await api.post(`/shifts/${shiftId}/collections`, { id: id(), attendantId: T.staffId, method: 'cash', amountSatang: 1 }, T.staffToken);
    await api.post(
      `/shifts/${shiftId}/collections`,
      { id: id(), attendantId: T.staffId, method: 'cash', amountSatang: 324_400 + diffSatang, supersedesId: first.body.collection.id, reason: 'พิมพ์ผิด' },
      T.staffToken,
    );
  } else {
    await api.post(`/shifts/${shiftId}/collections`, { id: id(), attendantId: T.staffId, method: 'cash', amountSatang: 324_400 + diffSatang }, T.staffToken);
  }
  r = await api.post(`/shifts/${shiftId}/submit`, {}, T.staffToken);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  if (opts.approve) {
    r = await api.post(`/shifts/${shiftId}/approve`, { acknowledgeWarnings: true, note: 'ตรวจแล้ว' }, T.managerToken);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
}

async function dip(date: string, mm: string) {
  const r = await h.api.post(`/tanks/${T.tanks.b7}/dips`, { id: id(), businessDate: date, levelMm: mm }, T.managerToken);
  assert.equal(r.status, 201, JSON.stringify(r.body));
}

before(async () => {
  h = await startHarness();
  T = await setupTenant(h.api, h.db, 'pilot-a');
  B = await setupTenant(h.api, h.db, 'pilot-b');
  await dip('2026-11-09', '1000'); // 10,000 ลิตร
  await day('2026-11-10', 1000, -5_000, { approve: true }); // ขาด 50 บาท
  await dip('2026-11-10', '990'); // ตามบัญชี 9,900 · วัดได้ 9,900
  await day('2026-11-11', 1100, 0, { approve: true, correct: true });
  await dip('2026-11-11', '978'); // ตามบัญชี 9,800 · วัดได้ 9,780 → ขาด 20 ลิตร
  await day('2026-11-12', 1200, 2_000); // เกิน 20 บาท · ยังไม่ยืนยัน
  await dip('2026-11-12', '968'); // ตามบัญชี 9,680 · วัดได้ 9,680
});

after(async () => {
  await h?.close();
});

const BASELINE = {
  periodFrom: '2026-10-01',
  periodTo: '2026-10-30',
  source: 'สมุดปิดกะ ต.ค. 69',
  shiftCount: 60,
  cashShortSatang: 600_000,
  cashOverSatang: 300_000,
  shiftsWithDiff: 40,
  fuelSoldLitres: '150000',
  fuelVarianceLitres: '-900',
  tankCount: 3,
  closeMinutes: 45,
  reportDelayHours: 24,
};

describe('รายงานผลการใช้ระบบ (ปั๊มนำร่อง)', () => {
  test('บันทึกตัวเลขตั้งต้นจากสมุด (แก้ได้ เก็บประวัติ)', async () => {
    const bad = await h.api.put(`/branches/${T.branchId}/pilot-baseline`, { ...BASELINE, shiftsWithDiff: 61 }, T.ownerToken);
    assert.equal(bad.status, 400);
    const r = await h.api.put(`/branches/${T.branchId}/pilot-baseline`, { ...BASELINE, closeMinutes: 50 }, T.ownerToken);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const again = await h.api.put(`/branches/${T.branchId}/pilot-baseline`, BASELINE, T.ownerToken);
    assert.equal(again.body.closeMinutes, 45);
    const got = await h.api.get(`/branches/${T.branchId}/pilot-baseline`, T.managerToken);
    assert.equal(got.body.fuelVarianceLitres, '-900.000');
    const audit = await h.api.get('/audit-log?limit=20', T.ownerToken);
    assert.ok(audit.body.some((a: { table: string; action: string }) => a.table === 'pilot_baselines' && a.action === 'UPDATE'));
  });

  test('ตัวเลขจากระบบ: เงินขาดเกิน น้ำมันขาดเกิน เวลาปิดกะ คุณภาพข้อมูล', async () => {
    const r = await h.api.get(`/branches/${T.branchId}/pilot-report?from=2026-11-10&to=2026-11-12`, T.ownerToken);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const s = r.body.system;
    assert.equal(s.shiftCount, 3);
    assert.equal(s.pendingApproval, 1);
    assert.deepEqual(
      { avg: s.cash.avgAbsDiffSatang, short: s.cash.shortSatang, over: s.cash.overSatang, diff: s.cash.shiftsWithDiff },
      { avg: 2333, short: 5000, over: 2000, diff: 2 },
    );
    const b7 = s.fuel.perTank.find((t: { tankId: string }) => t.tankId === T.tanks.b7);
    assert.deepEqual({ days: b7.days, sold: b7.soldLitres, variance: b7.varianceLitres }, { days: 3, sold: '300.000', variance: '-20.000' });
    assert.ok(s.closing.medianMinutes >= 14.9 && s.closing.medianMinutes <= 16, `เวลาปิดกะ ${s.closing.medianMinutes}`);
    assert.equal(s.closing.samples, 3);
    assert.equal(s.approval.samples, 2);
    assert.equal(s.quality.corrections, 1);
    assert.equal(s.quality.photoCoveragePercent, 0);
  });

  test('เทียบก่อน/หลัง และข้อความสรุปสำหรับกรณีศึกษา', async () => {
    const r = await h.api.get(`/branches/${T.branchId}/pilot-report?from=2026-11-10&to=2026-11-12`, T.ownerToken);
    const c = Object.fromEntries(r.body.comparisons.map((x: { key: string }) => [x.key, x]));
    assert.deepEqual(
      { before: c.cash_abs_per_shift.before, after: c.cash_abs_per_shift.after, change: c.cash_abs_per_shift.changePercent, better: c.cash_abs_per_shift.better },
      { before: 150, after: 23.33, change: -84.4, better: true },
    );
    assert.deepEqual([c.cash_short_per_30d.before, c.cash_short_per_30d.after], [6000, 500]);
    assert.deepEqual([c.cash_exact_percent.before, c.cash_exact_percent.after, c.cash_exact_percent.better], [33.3, 33.3, null]);
    assert.deepEqual([c.fuel_per_tank_30d.before, c.fuel_per_tank_30d.after, c.fuel_per_tank_30d.better], [300, 200, true]);
    assert.deepEqual([c.fuel_percent_of_sales.before, c.fuel_percent_of_sales.after, c.fuel_percent_of_sales.better], [0.6, 6.67, false]);
    assert.equal(c.close_minutes.before, 45);
    assert.equal(c.close_minutes.better, true);
    assert.equal(c.report_delay_hours.before, 24);
    assert.equal(c.report_delay_hours.better, true);

    assert.equal(r.body.gate2.streakDays, 3);
    assert.equal(r.body.gate2.brokenAt, '2026-11-09');
    assert.equal(r.body.gate2.passed, false);
    assert.match(r.body.summaryText, /เงินขาด\/เกินเฉลี่ยต่อกะ: 150\.00 บาท → 23\.33 บาท \(ลดลง 84\.4%\)/);
    assert.match(r.body.summaryText, /ปิดกะด้วยระบบต่อเนื่อง 3 วัน \(เป้าหมาย 30 วัน\)/);
  });

  test('เฉพาะเจ้าของ/ผู้จัดการ และลูกค้าอื่นเข้าถึงไม่ได้', async () => {
    assert.equal((await h.api.get(`/branches/${T.branchId}/pilot-report?from=2026-11-10&to=2026-11-12`, T.staffToken)).status, 403);
    assert.equal((await h.api.get(`/branches/${T.branchId}/pilot-baseline`, B.ownerToken)).status, 404);
    assert.equal((await h.api.put(`/branches/${T.branchId}/pilot-baseline`, BASELINE, B.ownerToken)).status, 404);
    const own = await h.api.get(`/branches/${B.branchId}/pilot-baseline`, B.ownerToken);
    assert.equal(own.status, 200);
    assert.equal(own.body, null);
  });
});

describe('ด่าน 2: นับวันที่ปิดกะด้วยระบบต่อเนื่อง', () => {
  const m = (entries: [string, number, number][]) => new Map(entries.map(([d, total, closed]) => [d, { total, closed }]));

  test('วันนี้ยังทำงานอยู่ไม่ตัดสาย', () => {
    const r = closingStreak(m([['2026-11-29', 2, 1], ['2026-11-28', 2, 2], ['2026-11-27', 3, 3]]), '2026-11-29', '2026-11-29');
    assert.deepEqual(r, { days: 2, brokenAt: '2026-11-26', reason: 'ไม่มีการปิดกะในระบบ' });
  });

  test('มีกะค้างไม่ส่งในวันก่อน → ตัดสาย', () => {
    const r = closingStreak(m([['2026-11-28', 2, 2], ['2026-11-27', 2, 1]]), '2026-11-28', '2026-11-29');
    assert.equal(r.days, 1);
    assert.equal(r.reason, 'ยังไม่ได้ส่งปิดกะ 1 กะ');
  });

  test('ไม่มีตัวเลขตั้งต้น → เทียบไม่ได้แต่ยังแสดงฝั่งระบบ', () => {
    const c = compare(null, {
      days: 30,
      shiftCount: 60,
      avgAbsDiffSatang: 1234,
      shortSatang: 10_000,
      overSatang: 0,
      shiftsWithDiff: 3,
      fuelSoldMilli: 0,
      tankAbsVarianceMilli: 0,
      fuelNetVarianceMilli: 0,
      tankDays: 0,
      closeMedianMinutes: null,
    });
    const cash = c.find((x) => x.key === 'cash_abs_per_shift')!;
    assert.equal(cash.before, null);
    assert.equal(cash.after, 12.34);
    assert.equal(cash.better, null);
  });
});

describe('รายการตั้งค่าที่ยังขาด (ติดตั้งปั๊มใหม่)', () => {
  test('ปั๊มใหม่เห็นสิ่งที่ต้องตั้งค่า และหายไปเมื่อตั้งครบ', async () => {
    const { createTenant } = await import('../src/tenants/provisioning.js');
    const { branchId } = await createTenant(h.db, {
      slug: 'fresh-pump',
      name: 'ปั๊มใหม่',
      branch: { code: 'HQ', name: 'สาขาใหม่' },
      owner: { username: 'owner', displayName: 'เจ้าของ', password: 'owner-pass' },
    });
    const token = await h.api.login('fresh-pump', 'owner', 'owner-pass');
    const setup = async () =>
      ((await h.api.get('/dashboard?from=2026-11-01&to=2026-11-02', token)).body.alerts as { kind: string; message: string }[])
        .filter((a) => a.kind === 'setup')
        .map((a) => a.message);
    const first = await setup();
    assert.ok(first.some((m) => m.includes('ยังไม่ได้เพิ่มถังน้ำมัน')));
    assert.ok(first.some((m) => m.includes('ยังไม่ได้เพิ่มหัวจ่าย')));
    assert.ok(first.some((m) => m.includes('ยังไม่มีบัญชีพนักงาน')));
    assert.ok(first.some((m) => m.includes('ยังไม่ได้เชื่อม LINE')));

    const fuels = (await h.api.get('/fuel-types', token)).body as { id: string; code: string }[];
    const b7 = fuels.find((f) => f.code === 'B7')!.id;
    const tank = await h.api.post(`/branches/${branchId}/tanks`, { code: 'T1', name: 'ถัง 1', fuelTypeId: b7, capacityLitres: '10000' }, token);
    await h.api.post(`/branches/${branchId}/nozzles`, { code: '1A', name: 'หัว 1A', fuelTypeId: b7, tankId: tank.body.id }, token);
    const mid = await setup();
    assert.ok(mid.some((m) => m.includes('ถัง 1 ยังไม่มีตารางแปลง')));
    assert.ok(mid.some((m) => m.includes('ยังไม่ได้ตั้งราคา ดีเซล B7')));

    await h.api.put(`/tanks/${tank.body.id}/calibration`, { points: [{ mm: '0', litres: '0' }, { mm: '2000', litres: '10000' }] }, token);
    await h.api.post(`/branches/${branchId}/prices`, { effectiveAt: new Date(Date.now() - 60_000).toISOString(), items: [{ fuelTypeId: b7, priceSatang: 3244 }] }, token);
    await h.api.post('/users', { username: 'staff1', displayName: 'พนักงาน', role: 'staff', password: '1234', branchIds: [branchId] }, token);
    const code = await h.api.post('/line/link-codes', {}, token);
    await h.db.query("SELECT app_line_link($1, 'Ufresh', 'user', null)", [code.body.code]);
    assert.deepEqual(await setup(), []);
  });
});
