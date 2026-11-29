/**
 * ลูกค้าเครดิต ใบสั่งน้ำมัน วางบิล รับชำระ ใบกำกับภาษี รายงานภาษีขาย และหน้าพิมพ์
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import pg from 'pg';

import { bahtText, formatDocNo, splitVat } from '../src/billing/money-text.js';
import { signResource, verifyResource } from '../src/billing/print.js';
import { APP_URL, Harness, id, openShiftWithReadings, OWNER_URL, setupTenant, startHarness, TenantFixture } from './helpers.js';

let h: Harness;
let T: TenantFixture;
let B: TenantFixture;
let today: string;
let shiftId: string;
const C: Record<string, string> = {};
const S: Record<string, string> = {};

const daysAgo = (n: number) => new Date(Date.parse(today) - n * 86_400_000).toISOString().slice(0, 10);
const be = () => String(Number(today.slice(0, 4)) + 543);

before(async () => {
  h = await startHarness();
  T = await setupTenant(h.api, h.db, 'bill-a');
  B = await setupTenant(h.api, h.db, 'bill-b');
  today = (await h.api.get(`/branches/${T.branchId}/setup`, T.ownerToken)).body.today;
  await h.api.patch('/settings', { legalName: 'บริษัท ปั๊มทดสอบ จำกัด', taxId: '0105561234567' }, T.ownerToken);
  await h.api.patch(`/branches/${T.branchId}`, { address: '99 ถ.มิตรภาพ ขอนแก่น', taxBranchNo: '00000' }, T.ownerToken);

  const fleet = await h.api.post(
    '/customers',
    {
      code: 'C001',
      name: 'บริษัท ขนส่งดี จำกัด',
      taxId: '0105555000011',
      taxBranchNo: '00000',
      address: '1 ถ.ศรีจันทร์ ขอนแก่น',
      isCredit: true,
      creditLimitSatang: 1_000_000,
      creditDays: 30,
    },
    T.ownerToken,
  );
  assert.equal(fleet.status, 201, JSON.stringify(fleet.body));
  C.fleet = fleet.body.id;
  const v = await h.api.post(`/customers/${C.fleet}/vehicles`, { plate: '70-1234', province: 'ขอนแก่น' }, T.managerToken);
  assert.equal(v.status, 201, JSON.stringify(v.body));
  C.truck = v.body.id;
  const farm = await h.api.post(
    '/customers',
    { code: 'C002', name: 'สวนผลไม้ใจดี', address: '2 หมู่ 3 ขอนแก่น', isCredit: true, creditDays: 0 },
    T.ownerToken,
  );
  C.farm = farm.body.id;

  shiftId = await openShiftWithReadings(h.api, T, T.staffToken, today, 1, { n1: '1000', n2: '2000', n3: '3000' });
});

after(async () => {
  await h?.close();
});

describe('ตัวช่วยเอกสารภาษี', () => {
  test('จำนวนเงินเป็นตัวอักษรไทย', () => {
    assert.equal(bahtText(0), 'ศูนย์บาทถ้วน');
    assert.equal(bahtText(100), 'หนึ่งบาทถ้วน');
    assert.equal(bahtText(1100), 'สิบเอ็ดบาทถ้วน');
    assert.equal(bahtText(2100), 'ยี่สิบเอ็ดบาทถ้วน');
    assert.equal(bahtText(10_100), 'หนึ่งร้อยเอ็ดบาทถ้วน');
    assert.equal(bahtText(589_280), 'ห้าพันแปดร้อยเก้าสิบสองบาทแปดสิบสตางค์');
    assert.equal(bahtText(100_000_025), 'หนึ่งล้านบาทยี่สิบห้าสตางค์');
    assert.equal(bahtText(100_000_100), 'หนึ่งล้านเอ็ดบาทถ้วน');
    assert.equal(bahtText(2_100_000_000), 'ยี่สิบเอ็ดล้านบาทถ้วน');
    assert.equal(bahtText(50), 'ห้าสิบสตางค์');
    assert.equal(bahtText(1), 'หนึ่งสตางค์');
  });

  test('แยก VAT จากราคารวม VAT', () => {
    assert.deepEqual(splitVat(10_700, 700, true), { subtotalSatang: 10_000, vatSatang: 700 });
    assert.deepEqual(splitVat(589_280, 700, true), { subtotalSatang: 550_729, vatSatang: 38_551 });
    assert.deepEqual(splitVat(589_280, 700, false), { subtotalSatang: 589_280, vatSatang: 0 });
    assert.equal(formatDocNo('credit_invoice', '2569', 12), 'IV2569-000012');
  });

  test('ลิงก์พิมพ์: ปลอมไม่ได้ ใช้ข้ามเอกสารไม่ได้ และหมดอายุ', () => {
    const t = signResource('s', 'tenant', 'invoice:1', 1_000_000);
    assert.equal(verifyResource('s', t, 'invoice:1', 1_000_000), 'tenant');
    assert.throws(() => verifyResource('s', t, 'invoice:2', 1_000_000), /ไม่ถูกต้อง/);
    assert.throws(() => verifyResource('x', t, 'invoice:1', 1_000_000), /ไม่ถูกต้อง/);
    assert.throws(() => verifyResource('s', t, 'invoice:1', 1_000_000 + 16 * 60_000), /หมดอายุ/);
  });
});

describe('ลูกค้าเครดิตและใบสั่งน้ำมัน', () => {
  test('พนักงานเพิ่มลูกค้าทั่วไปได้ แต่เปิดเครดิตไม่ได้', async () => {
    const no = await h.api.post('/customers', { code: 'X1', name: 'ลูกค้า', isCredit: true }, T.staffToken);
    assert.equal(no.status, 403);
    const ok = await h.api.post('/customers', { code: 'W001', name: 'นายสมหมาย ขอใบกำกับ', address: '5 ถ.กลางเมือง' }, T.staffToken);
    assert.equal(ok.status, 201);
    C.walkin = ok.body.id;
  });

  test('บันทึกใบสั่งน้ำมันในกะ (ลิตรหรือบาท) ใช้ราคาที่ตรึงในกะ และส่งซ้ำได้', async () => {
    const body = { id: id(), customerId: C.fleet, vehicleId: C.truck, fuelTypeId: T.fuel.b7, litres: '100', slipNo: 'PO-0001', odometer: 152300 };
    const r = await h.api.post(`/shifts/${shiftId}/credit-sales`, body, T.staffToken);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.creditSale.amountSatang, 324_400);
    assert.equal(r.body.creditSale.plate, '70-1234');
    assert.deepEqual(r.body.warnings, []);
    const again = await h.api.post(`/shifts/${shiftId}/credit-sales`, body, T.staffToken);
    assert.equal(again.body.creditSale.id, r.body.creditSale.id);
    S.diesel = r.body.creditSale.id;

    const byAmount = await h.api.post(
      `/shifts/${shiftId}/credit-sales`,
      { id: id(), customerId: C.fleet, fuelTypeId: T.fuel.g95, amountSatang: 200_000, plate: '1กข 999' },
      T.staffToken,
    );
    assert.equal(byAmount.body.creditSale.litres, '52.840'); // 2,000 ÷ 37.85
    assert.equal(byAmount.body.creditSale.amountSatang, 200_000);
    S.g95 = byAmount.body.creditSale.id;
  });

  test('เกินวงเงิน: บันทึกได้ (น้ำมันออกไปแล้ว) แต่ทำเครื่องหมายและแจ้งเจ้าของ', async () => {
    const r = await h.api.post(
      `/shifts/${shiftId}/credit-sales`,
      { id: id(), customerId: C.fleet, vehicleId: C.truck, fuelTypeId: T.fuel.b7, litres: '200' },
      T.staffToken,
    );
    assert.equal(r.status, 201);
    assert.equal(r.body.creditSale.overLimit, true);
    assert.match(r.body.warnings[0], /เกินวงเงิน 10,000\.00 บาท/);
    S.over = r.body.creditSale.id;
    const n = await h.db.withTenant({ tenantId: T.tenantId, userId: null }, (tx) =>
      tx.query("SELECT message FROM notifications WHERE kind = 'credit_limit'"),
    );
    assert.equal(n.rowCount, 1);
    assert.match(n.rows[0].message, /บริษัท ขนส่งดี จำกัด · 70-1234/);
  });

  test('ยกเลิก/แก้ใบสั่ง = รายการใหม่ต่อสาย ต้องมีเหตุผล', async () => {
    const noReason = await h.api.post(
      `/shifts/${shiftId}/credit-sales`,
      { id: id(), customerId: C.fleet, fuelTypeId: T.fuel.b7, voided: true, supersedesId: S.over },
      T.staffToken,
    );
    assert.equal(noReason.status, 400);
    const v = await h.api.post(
      `/shifts/${shiftId}/credit-sales`,
      { id: id(), customerId: C.fleet, fuelTypeId: T.fuel.b7, voided: true, supersedesId: S.over, reason: 'บันทึกซ้ำ' },
      T.staffToken,
    );
    assert.equal(v.body.creditSale.voided, true);
    const fix = await h.api.post(
      `/shifts/${shiftId}/credit-sales`,
      { id: id(), customerId: C.fleet, vehicleId: C.truck, fuelTypeId: T.fuel.b7, litres: '120', supersedesId: S.diesel, reason: 'อ่านลิตรผิด', slipNo: 'PO-0001' },
      T.staffToken,
    );
    assert.equal(fix.status, 201, JSON.stringify(fix.body));
    assert.equal(fix.body.creditSale.amountSatang, 389_280);
    S.diesel = fix.body.creditSale.id;
  });

  test('ปิดกะ: ช่องเงินเชื่อต้องตรงกับใบสั่งน้ำมันรวม', async () => {
    let d = (await h.api.get(`/shifts/${shiftId}`, T.staffToken)).body;
    assert.equal(d.creditSales.filter((c: { voided: boolean }) => !c.voided).length, 2);
    assert.equal(d.history.creditSales.length, 5);
    assert.ok(d.issues.some((i: { code: string }) => i.code === 'CREDIT_SLIPS_MISMATCH'));
    await h.api.post(`/shifts/${shiftId}/collections`, { id: id(), attendantId: T.staffId, method: 'credit', amountSatang: 589_280 }, T.staffToken);
    d = (await h.api.get(`/shifts/${shiftId}`, T.staffToken)).body;
    assert.ok(!d.issues.some((i: { code: string }) => i.code === 'CREDIT_SLIPS_MISMATCH'));
  });

  test('ข้อมูลออฟไลน์ของแอปมีลูกค้าเครดิต รถ และวงเงินคงเหลือ', async () => {
    const setup = (await h.api.get(`/branches/${T.branchId}/setup`, T.staffToken)).body;
    const fleet = setup.creditCustomers.find((c: { id: string }) => c.id === C.fleet);
    assert.equal(fleet.availableSatang, 1_000_000 - 589_280);
    assert.deepEqual(fleet.vehicles.map((v: { plate: string }) => v.plate), ['70-1234']);
    assert.equal(setup.vatRegistered, true);
  });
});

describe('วางบิล รับชำระ และติดตามหนี้', () => {
  let invoiceId: string;

  test('ใบที่ค้างนาน: ลูกค้าเครดิต 0 วัน วางบิลย้อนหลัง 7 วัน → เกินกำหนด', async () => {
    const slip = await h.api.post(
      `/shifts/${shiftId}/credit-sales`,
      { id: id(), customerId: C.farm, fuelTypeId: T.fuel.b7, litres: '10' },
      T.staffToken,
    );
    const r = await h.api.post(
      '/tax-invoices',
      { id: id(), kind: 'credit_invoice', branchId: T.branchId, customerId: C.farm, creditSaleIds: [slip.body.creditSale.id], issueDate: daysAgo(7) },
      T.managerToken,
    );
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.docNo, `IV${String(Number(daysAgo(7).slice(0, 4)) + 543)}-000001`);
    assert.equal(r.body.dueDate, daysAgo(7));
  });

  test('ออกใบแจ้งหนี้/ใบกำกับภาษีจากใบสั่งน้ำมัน: รวมบรรทัดตามน้ำมัน แยก VAT ครบกำหนดตามเครดิต', async () => {
    const detail = (await h.api.get(`/customers/${C.fleet}`, T.managerToken)).body;
    assert.equal(detail.unbilled.length, 2);
    assert.equal(detail.balance.unbilledSatang, 589_280);
    const r = await h.api.post(
      '/tax-invoices',
      { id: id(), kind: 'credit_invoice', branchId: T.branchId, customerId: C.fleet, creditSaleIds: detail.unbilled.map((u: { id: string }) => u.id) },
      T.managerToken,
    );
    assert.equal(r.status, 201, JSON.stringify(r.body));
    invoiceId = r.body.id;
    assert.equal(r.body.title, 'ใบแจ้งหนี้/ใบกำกับภาษี');
    assert.equal(r.body.docNo, `IV${be()}-000002`);
    assert.deepEqual(
      r.body.lines.map((l: { description: string; quantity: string; amountSatang: number }) => [l.description, l.quantity, l.amountSatang]),
      [
        ['ดีเซล B7', '120.000', 389_280],
        ['แก๊สโซฮอล์ 95', '52.840', 200_000],
      ],
    );
    assert.deepEqual([r.body.subtotalSatang, r.body.vatSatang, r.body.totalSatang], [550_729, 38_551, 589_280]);
    assert.equal(r.body.totalText, 'ห้าพันแปดร้อยเก้าสิบสองบาทแปดสิบสตางค์');
    assert.equal(r.body.buyer.taxId, '0105555000011');
    assert.equal(r.body.buyer.branchLabel, 'สำนักงานใหญ่');
    assert.equal(r.body.seller.name, 'บริษัท ปั๊มทดสอบ จำกัด');
    assert.equal(r.body.slips.length, 2);
    assert.equal(Date.parse(r.body.dueDate) - Date.parse(today), 30 * 86_400_000);
  });

  test('วางบิลซ้ำหรือแก้ใบสั่งที่วางบิลแล้วไม่ได้', async () => {
    const dup = await h.api.post(
      '/tax-invoices',
      { id: id(), kind: 'credit_invoice', branchId: T.branchId, customerId: C.fleet, creditSaleIds: [S.diesel] },
      T.managerToken,
    );
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'ALREADY_INVOICED');
    const fix = await h.api.post(
      `/shifts/${shiftId}/credit-sales`,
      { id: id(), customerId: C.fleet, fuelTypeId: T.fuel.b7, litres: '1', supersedesId: S.diesel, reason: 'x' },
      T.managerToken,
    );
    assert.equal(fix.status, 409);
    assert.equal(fix.body.error.code, 'CREDIT_SALE_INVOICED');
    const staff = await h.api.post('/tax-invoices', { id: id(), kind: 'credit_invoice', branchId: T.branchId, customerId: C.fleet, creditSaleIds: [S.g95] }, T.staffToken);
    assert.equal(staff.status, 403);
  });

  test('รับชำระบางส่วน → ออกใบเสร็จ ตัดหนี้ ยอดค้างลดลง · จ่ายเกินยอดค้างไม่ได้', async () => {
    const over = await h.api.post(
      `/customers/${C.fleet}/payments`,
      { id: id(), branchId: T.branchId, paidOn: today, amountSatang: 1_000_000, method: 'transfer' },
      T.managerToken,
    );
    assert.equal(over.status, 422);
    const p = await h.api.post(
      `/customers/${C.fleet}/payments`,
      { id: id(), branchId: T.branchId, paidOn: today, amountSatang: 200_000, method: 'transfer', reference: 'KBank 12345' },
      T.managerToken,
    );
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.equal(p.body.receiptNo, `RC${be()}-000001`);
    assert.equal(p.body.allocations[0].invoiceId, invoiceId);
    assert.equal(p.body.amountText, 'สองพันบาทถ้วน');
    S.payment = p.body.id;
    const d = (await h.api.get(`/customers/${C.fleet}`, T.managerToken)).body;
    assert.equal(d.balance.billedOutstandingSatang, 389_280);
    assert.equal(d.balance.availableSatang, 1_000_000 - 389_280);
  });

  test('ลูกหนี้: อายุหนี้และยอดเกินกำหนด · แจ้งเตือนใน Dashboard', async () => {
    const r = (await h.api.get('/receivables', T.managerToken)).body;
    assert.equal(r.customers[0].customer.id, C.farm, 'คนที่เกินกำหนดอยู่บนสุด');
    assert.equal(r.customers[0].balance.overdueSatang, 32_440);
    assert.equal(r.customers[0].balance.aging.d1to30, 32_440);
    assert.equal(r.totals.overdueSatang, 32_440);
    const dash = await h.api.get(`/dashboard?from=${today}&to=${today}`, T.ownerToken);
    assert.ok(dash.body.alerts.some((a: { kind: string; message: string }) => a.kind === 'overdue' && a.message.includes('สวนผลไม้ใจดี')));
    assert.equal((await h.api.get('/receivables', T.staffToken)).status, 403);
  });

  test('ยกเลิกใบแจ้งหนี้: ต้องยกเลิกใบเสร็จก่อน · เลขที่ไม่ถูกใช้ซ้ำ · ใบสั่งกลับไปรอวางบิล', async () => {
    const blocked = await h.api.post(`/tax-invoices/${invoiceId}/cancel`, { reason: 'ราคาผิด' }, T.managerToken);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'INVOICE_HAS_PAYMENTS');
    assert.equal((await h.api.post(`/tax-invoices/${invoiceId}/cancel`, { reason: 'x' }, T.staffToken)).status, 403);
    await h.api.post(`/payments/${S.payment}/cancel`, { reason: 'โอนผิดบัญชี' }, T.managerToken);
    const c = await h.api.post(`/tax-invoices/${invoiceId}/cancel`, { reason: 'ที่อยู่ลูกค้าผิด' }, T.managerToken);
    assert.equal(c.status, 201, JSON.stringify(c.body));
    assert.equal(c.body.status, 'cancelled');
    const d = (await h.api.get(`/customers/${C.fleet}`, T.managerToken)).body;
    assert.equal(d.unbilled.length, 2);
    const again = await h.api.post(
      '/tax-invoices',
      { id: id(), kind: 'credit_invoice', branchId: T.branchId, customerId: C.fleet, creditSaleIds: d.unbilled.map((u: { id: string }) => u.id), replacesId: invoiceId },
      T.managerToken,
    );
    assert.equal(again.body.docNo, `IV${be()}-000003`);
    assert.equal(again.body.replacesId, invoiceId);
  });
});

describe('ใบกำกับภาษีขายเงินสด', () => {
  test('เต็มรูป: ต้องมีชื่อและที่อยู่ผู้ซื้อ · พนักงานออกได้', async () => {
    const noAddr = await h.api.post(
      '/tax-invoices',
      { id: id(), kind: 'tax_invoice', branchId: T.branchId, buyer: { name: 'นายเอ' }, items: [{ fuelTypeId: T.fuel.b7, litres: '10' }] },
      T.staffToken,
    );
    assert.equal(noAddr.status, 422);
    assert.equal(noAddr.body.error.code, 'BUYER_ADDRESS_REQUIRED');
    const r = await h.api.post(
      '/tax-invoices',
      { id: id(), kind: 'tax_invoice', branchId: T.branchId, customerId: C.walkin, items: [{ fuelTypeId: T.fuel.b7, litres: '30.5' }], vehiclePlate: 'กข 1234', shiftId },
      T.staffToken,
    );
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.docNo, `TX${be()}-000001`);
    assert.equal(r.body.totalSatang, 98_942); // 30.5 × 32.44
    assert.equal(r.body.title, 'ใบกำกับภาษี');
  });

  test('อย่างย่อ: ไม่ต้องมีผู้ซื้อ', async () => {
    const r = await h.api.post(
      '/tax-invoices',
      { id: id(), kind: 'abb', branchId: T.branchId, items: [{ fuelTypeId: T.fuel.g95, amountSatang: 50_000 }] },
      T.staffToken,
    );
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.docNo, `AB${be()}-000001`);
    assert.equal(r.body.buyer, null);
    assert.equal(r.body.vatSatang, 3271);
  });

  test('ออกย้อนหลังก่อนฉบับล่าสุดไม่ได้ (เลขที่ต้องเรียงตามวันที่)', async () => {
    const r = await h.api.post(
      '/tax-invoices',
      { id: id(), kind: 'abb', branchId: T.branchId, issueDate: daysAgo(1), items: [{ fuelTypeId: T.fuel.g95, amountSatang: 10_000 }] },
      T.staffToken,
    );
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'ISSUE_DATE_BEFORE_LAST');
  });
});

describe('รายงานภาษีขายและหน้าพิมพ์', () => {
  test('รายงานภาษีขายรายเดือน: ฉบับที่ยกเลิกแสดงยอด 0 · ใบอย่างย่อสรุปรายวัน · CSV', async () => {
    const month = today.slice(0, 7);
    const r = await h.api.get(`/reports/sales-tax?branchId=${T.branchId}&month=${month}`, T.ownerToken);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const cancelled = r.body.rows.find((x: { docNo: string }) => x.docNo === `IV${be()}-000002`);
    assert.ok(cancelled.cancelled);
    assert.equal(cancelled.totalSatang, 0);
    assert.equal(r.body.abbDaily.length, 1);
    const issuedTotal = r.body.rows.reduce((a: number, x: { totalSatang: number }) => a + x.totalSatang, 0) + 50_000;
    assert.equal(r.body.totals.all.totalSatang, issuedTotal);
    assert.equal(r.body.seller.taxIdText, '0-1055-61234-56-7');

    const link = await h.api.post('/reports/sales-tax/print-link', { branchId: T.branchId, month, format: 'csv' }, T.ownerToken);
    const csv = await h.app.getHttpAdapter().getInstance().inject({ method: 'GET', url: link.body.path });
    assert.equal(csv.statusCode, 200);
    assert.ok(csv.body.startsWith('﻿รายงานภาษีขาย'));
    assert.match(csv.headers['content-disposition'] as string, /sales-tax-/);
  });

  test('หน้าพิมพ์ใบกำกับภาษี: เปิดด้วยลิงก์ที่เซ็นแล้ว มีต้นฉบับ/สำเนา และจำนวนเงินตัวอักษร', async () => {
    const list = await h.api.get(`/tax-invoices?branchId=${T.branchId}&from=${daysAgo(10)}&to=${today}&kind=credit_invoice&status=issued`, T.staffToken);
    const inv = list.body.find((x: { customerId: string }) => x.customerId === C.fleet);
    const link = await h.api.post(`/tax-invoices/${inv.id}/print-link`, {}, T.staffToken);
    assert.equal(link.status, 201);
    const page = await h.app.getHttpAdapter().getInstance().inject({ method: 'GET', url: link.body.path });
    assert.equal(page.statusCode, 200);
    assert.match(page.headers['content-type'] as string, /text\/html/);
    for (const s of ['ใบแจ้งหนี้/ใบกำกับภาษี', inv.docNo, 'ต้นฉบับ', 'สำเนา', 'ห้าพันแปดร้อยเก้าสิบสองบาทแปดสิบสตางค์', '0-1055-55000-01-1', 'PO-0001', 'สำนักงานใหญ่']) {
      assert.ok(page.body.includes(s), `หน้าพิมพ์ต้องมี "${s}"`);
    }
    const tampered = await h.app.getHttpAdapter().getInstance().inject({ method: 'GET', url: link.body.path.replace(/t=([^&]{5})/, 't=AAAAA') });
    assert.equal(tampered.statusCode, 401);
    const noToken = await h.app.getHttpAdapter().getInstance().inject({ method: 'GET', url: `/api/v1/print/tax-invoices/${inv.id}` });
    assert.equal(noToken.statusCode, 401);
    // ลูกค้ารายอื่นขอลิงก์ไม่ได้
    assert.equal((await h.api.post(`/tax-invoices/${inv.id}/print-link`, {}, B.ownerToken)).status, 404);
    assert.equal((await h.api.get(`/tax-invoices/${inv.id}`, B.ownerToken)).status, 404);
  });
});

describe('ความถูกต้องของเอกสาร', () => {
  test('ใบกำกับภาษีแก้ไขไม่ได้แม้ใช้ SQL ตรง ทำได้แค่ยกเลิก', async () => {
    const app = new pg.Client({ connectionString: APP_URL });
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await app.connect();
    await owner.connect();
    try {
      await app.query('BEGIN');
      await app.query("SELECT set_config('app.tenant_id', $1, true)", [T.tenantId]);
      await assert.rejects(app.query('UPDATE tax_invoices SET total_satang = 1'), /permission denied/);
      await app.query('ROLLBACK');
      await assert.rejects(owner.query('UPDATE tax_invoices SET total_satang = total_satang'), /แก้ไขไม่ได้/);
      await assert.rejects(owner.query("UPDATE tax_invoices SET status = 'issued' WHERE status = 'cancelled'"), /แก้ไขไม่ได้/);
      await assert.rejects(owner.query('UPDATE credit_sales SET amount_satang = 1'), /เพิ่มอย่างเดียว/);
    } finally {
      await app.end();
      await owner.end();
    }
  });

  test('กิจการไม่จด VAT: ออกใบอย่างย่อไม่ได้ · บิลเงินสดไม่แยกภาษี', async () => {
    await h.api.patch('/settings', { vatRegistered: false }, B.ownerToken);
    const abb = await h.api.post('/tax-invoices', { id: id(), kind: 'abb', branchId: B.branchId, items: [{ fuelTypeId: B.fuel.b7, litres: '1' }] }, B.ownerToken);
    assert.equal(abb.status, 422);
    assert.equal(abb.body.error.code, 'NOT_VAT_REGISTERED');
    const bill = await h.api.post(
      '/tax-invoices',
      { id: id(), kind: 'tax_invoice', branchId: B.branchId, buyer: { name: 'ลูกค้า' }, items: [{ fuelTypeId: B.fuel.b7, litres: '10' }] },
      B.ownerToken,
    );
    assert.equal(bill.status, 201, JSON.stringify(bill.body));
    assert.equal(bill.body.title, 'บิลเงินสด');
    assert.equal(bill.body.vatSatang, 0);
    assert.equal(bill.body.docNo, `TX${be()}-000001`, 'เลขที่แยกตามสาขาของแต่ละลูกค้า');
  });

  test('ต้องตั้งเลขผู้เสียภาษีก่อนออกใบกำกับภาษี', async () => {
    const { createTenant } = await import('../src/tenants/provisioning.js');
    const t = await createTenant(h.db, { slug: 'no-taxid', name: 'ปั๊มใหม่', branch: { code: 'HQ', name: 'สาขา' }, owner: { username: 'owner', displayName: 'เจ้าของ', password: 'owner-pass' } });
    const token = await h.api.login('no-taxid', 'owner', 'owner-pass');
    const fuels = (await h.api.get('/fuel-types', token)).body as { id: string }[];
    const r = await h.api.post('/tax-invoices', { id: id(), kind: 'abb', branchId: t.branchId, items: [{ fuelTypeId: fuels[0]!.id, amountSatang: 100, priceSatang: 3000 }] }, token);
    assert.equal(r.status, 422);
    assert.equal(r.body.error.code, 'SELLER_TAX_ID_REQUIRED');
  });
});
