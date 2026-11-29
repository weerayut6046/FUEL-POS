import type { AuthCtx } from '../auth/auth-context.js';
import { assertBranch } from '../common/access.js';
import { formatBaht } from '../common/units.js';
import { Db, many, one, Tx } from '../db/db.js';
import { formatTaxId, splitVat, taxBranchLabel } from './money-text.js';
import { sellerInfo } from './invoices.js';

export const THAI_MONTHS = [
  'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม',
];

export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${THAI_MONTHS[m! - 1]} ${y! + 543}`;
}

export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/**
 * รายงานภาษีขายรายเดือนต่อสถานประกอบการ (สาขา)
 * - ใบกำกับภาษีเต็มรูป/ใบแจ้งหนี้: แสดงทุกฉบับเรียงตามเลขที่ (ฉบับที่ยกเลิกแสดงไว้ ยอดเป็น 0)
 * - ใบกำกับภาษีอย่างย่อ: สรุปรายวัน (เลขแรก–เลขสุดท้าย)
 * - ยอดขายตามมิเตอร์ทั้งเดือน: ให้นักบัญชีใช้เทียบภาษีขายทั้งหมด (รวมส่วนที่ไม่ได้ออกใบกำกับ)
 */
export async function salesTaxReport(db: Db, auth: AuthCtx, branchId: string, month: string) {
  return db.withTenant(auth, async (tx) => {
    await assertBranch(tx, auth, branchId);
    return buildSalesTax(tx, branchId, month);
  });
}

export async function buildSalesTax(tx: Tx, branchId: string, month: string) {
  const { from, to } = monthRange(month);
  const seller = await sellerInfo(tx, branchId);
  const docs = await many<{
    issue_date: string;
    doc_no: string;
    kind: string;
    buyer_name: string | null;
    buyer_tax_id: string | null;
    buyer_branch_no: string | null;
    subtotal_satang: number;
    vat_satang: number;
    total_satang: number;
    status: string;
  }>(
    tx,
    `SELECT issue_date, doc_no, kind, buyer_name, buyer_tax_id, buyer_branch_no, subtotal_satang, vat_satang, total_satang, status
     FROM tax_invoices WHERE branch_id = $1 AND issue_date BETWEEN $2 AND $3 AND kind IN ('credit_invoice', 'tax_invoice')
     ORDER BY issue_date, doc_no`,
    [branchId, from, to],
  );
  const abb = await many<{ issue_date: string; first_no: string; last_no: string; n: number; cancelled: number; subtotal: number; vat: number; total: number }>(
    tx,
    `SELECT issue_date, min(doc_no) AS first_no, max(doc_no) AS last_no, count(*)::int AS n,
            count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
            coalesce(sum(subtotal_satang) FILTER (WHERE status = 'issued'), 0)::bigint AS subtotal,
            coalesce(sum(vat_satang) FILTER (WHERE status = 'issued'), 0)::bigint AS vat,
            coalesce(sum(total_satang) FILTER (WHERE status = 'issued'), 0)::bigint AS total
     FROM tax_invoices WHERE branch_id = $1 AND issue_date BETWEEN $2 AND $3 AND kind = 'abb'
     GROUP BY issue_date ORDER BY issue_date`,
    [branchId, from, to],
  );
  const meter = await one<{ amount: number }>(
    tx,
    `SELECT coalesce(sum(round((meter_litres - test_litres) * price_satang)), 0)::bigint AS amount
     FROM shift_lines WHERE branch_id = $1 AND business_date BETWEEN $2 AND $3
       AND status IN ('submitted', 'approved') AND meter_litres IS NOT NULL`,
    [branchId, from, to],
  );

  const rows = docs.map((d, i) => {
    const cancelled = d.status === 'cancelled';
    return {
      no: i + 1,
      date: d.issue_date,
      docNo: d.doc_no,
      kind: d.kind,
      buyerName: d.buyer_name ?? '',
      buyerTaxId: d.buyer_tax_id,
      buyerBranch: d.buyer_tax_id ? taxBranchLabel(d.buyer_branch_no ?? '00000') : '',
      subtotalSatang: cancelled ? 0 : d.subtotal_satang,
      vatSatang: cancelled ? 0 : d.vat_satang,
      totalSatang: cancelled ? 0 : d.total_satang,
      cancelled,
    };
  });
  const abbDaily = abb.map((a) => ({
    date: a.issue_date,
    firstNo: a.first_no,
    lastNo: a.last_no,
    count: a.n,
    cancelled: a.cancelled,
    subtotalSatang: a.subtotal,
    vatSatang: a.vat,
    totalSatang: a.total,
  }));
  const sum = (xs: { subtotalSatang: number; vatSatang: number; totalSatang: number }[]) =>
    xs.reduce((t, x) => ({ subtotalSatang: t.subtotalSatang + x.subtotalSatang, vatSatang: t.vatSatang + x.vatSatang, totalSatang: t.totalSatang + x.totalSatang }), {
      subtotalSatang: 0,
      vatSatang: 0,
      totalSatang: 0,
    });
  const fullTotals = sum(rows);
  const abbTotals = sum(abbDaily);
  const meterVat = splitVat(meter.amount, seller.vatRateBp, seller.vatRegistered);
  return {
    month,
    monthLabel: monthLabel(month),
    seller: { ...seller, branchLabel: taxBranchLabel(seller.branchNo), taxIdText: formatTaxId(seller.taxId) },
    rows,
    abbDaily,
    totals: {
      full: fullTotals,
      abb: abbTotals,
      all: {
        subtotalSatang: fullTotals.subtotalSatang + abbTotals.subtotalSatang,
        vatSatang: fullTotals.vatSatang + abbTotals.vatSatang,
        totalSatang: fullTotals.totalSatang + abbTotals.totalSatang,
      },
    },
    meterSales: { totalSatang: meter.amount, ...meterVat },
  };
}

const csvCell = (v: string | number) => {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV สำหรับนักบัญชี (เปิดด้วย Excel ได้ภาษาไทย) */
export function salesTaxCsv(r: Awaited<ReturnType<typeof buildSalesTax>>): string {
  const money = (s: number) => formatBaht(s).replace(/,/g, '');
  const lines: (string | number)[][] = [
    ['รายงานภาษีขาย', r.monthLabel],
    ['ผู้ประกอบการ', r.seller.name],
    ['เลขประจำตัวผู้เสียภาษี', r.seller.taxIdText, r.seller.branchLabel],
    [],
    ['ลำดับ', 'วันที่', 'เลขที่', 'ชื่อผู้ซื้อ', 'เลขประจำตัวผู้เสียภาษีผู้ซื้อ', 'สถานประกอบการ', 'มูลค่าสินค้า', 'ภาษีมูลค่าเพิ่ม', 'รวม', 'หมายเหตุ'],
    ...r.rows.map((x) => [x.no, x.date, x.docNo, x.buyerName, x.buyerTaxId ?? '', x.buyerBranch, money(x.subtotalSatang), money(x.vatSatang), money(x.totalSatang), x.cancelled ? 'ยกเลิก' : '']),
    ...r.abbDaily.map((a, i) => [
      r.rows.length + i + 1,
      a.date,
      a.firstNo === a.lastNo ? a.firstNo : `${a.firstNo} - ${a.lastNo}`,
      `ใบกำกับภาษีอย่างย่อ ${a.count} ฉบับ`,
      '',
      '',
      money(a.subtotalSatang),
      money(a.vatSatang),
      money(a.totalSatang),
      a.cancelled ? `ยกเลิก ${a.cancelled} ฉบับ` : '',
    ]),
    ['', '', '', 'รวม', '', '', money(r.totals.all.subtotalSatang), money(r.totals.all.vatSatang), money(r.totals.all.totalSatang), ''],
    [],
    ['ยอดขายตามมิเตอร์ทั้งเดือน (รวม VAT)', money(r.meterSales.totalSatang)],
    ['ภาษีขายจากยอดขายทั้งเดือน (คำนวณ)', money(r.meterSales.vatSatang)],
  ];
  return '﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
