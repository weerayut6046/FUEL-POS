/**
 * หน้าพิมพ์เอกสาร (HTML) — เปิดในเบราว์เซอร์แล้วพิมพ์/บันทึกเป็น PDF
 *
 * ใช้ HTML แทนการสร้าง PDF ฝั่งเซิร์ฟเวอร์ เพราะเบราว์เซอร์จัดวางสระ/วรรณยุกต์ไทยได้ถูกต้องเสมอ
 * ลิงก์พิมพ์เซ็นด้วย HMAC และหมดอายุใน 15 นาที → เปิดจากแอปมือถือในเบราว์เซอร์ได้โดยไม่ต้องส่ง token เข้าสู่ระบบ
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import { Body, Controller, Get, Header, Inject, Injectable, Param, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';

import { AuthCtx, CurrentAuth, Public, Roles } from '../auth/auth-context.js';
import { assertBranch } from '../common/access.js';
import { notFound, unauthorized } from '../common/errors.js';
import { formatBaht, litresToMilli } from '../common/units.js';
import { parse, uuid } from '../common/validation.js';
import { APP_CONFIG, AppConfig } from '../config.js';
import { Db, maybeOne } from '../db/db.js';
import { InvoicesService, sellerInfo } from './invoices.js';
import { formatTaxId, taxBranchLabel } from './money-text.js';
import { buildSalesTax, salesTaxCsv, salesTaxReport, THAI_MONTHS } from './sales-tax.js';

const TTL_SECONDS = 15 * 60;

export function signResource(secret: string, tenantId: string, resource: string, now = Date.now()): string {
  const exp = Math.floor(now / 1000) + TTL_SECONDS;
  const payload = Buffer.from(JSON.stringify({ t: tenantId, r: resource, e: exp })).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyResource(secret: string, token: string, resource: string, now = Date.now()): string {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) throw unauthorized('ลิงก์ไม่ถูกต้อง');
  const expected = createHmac('sha256', secret).update(payload).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw unauthorized('ลิงก์ไม่ถูกต้อง');
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { t: string; r: string; e: number };
  if (data.r !== resource) throw unauthorized('ลิงก์ไม่ถูกต้อง');
  if (data.e * 1000 < now) throw unauthorized('ลิงก์หมดอายุ กรุณาเปิดจากแอปอีกครั้ง');
  return data.t;
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function thaiLongDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${THAI_MONTHS[m! - 1]} ${y! + 543}`;
}

const qty = (litres: string) => (litresToMilli(litres) / 1000).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

const BASE_CSS = `
  @import url('https://fonts.googleapis.com/css2?family=Sarabun:wght@400;600;700&display=swap');
  * { box-sizing: border-box; }
  body { font-family: 'Sarabun', 'Noto Sans Thai', 'Tahoma', sans-serif; color: #111; margin: 0; background: #e8e8e8; font-size: 14px; }
  .page { background: #fff; width: 210mm; min-height: 297mm; margin: 12px auto; padding: 14mm; position: relative; }
  .toolbar { text-align: center; padding: 12px; }
  .toolbar button { font: inherit; font-size: 16px; padding: 8px 20px; cursor: pointer; }
  h1 { font-size: 22px; margin: 0; }
  .muted { color: #555; }
  .row { display: flex; justify-content: space-between; gap: 16px; }
  .box { border: 1px solid #999; border-radius: 6px; padding: 8px 10px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #999; padding: 5px 8px; vertical-align: top; }
  th { background: #f2f2f2; font-weight: 600; }
  td.n, th.n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .copy { position: absolute; top: 14mm; right: 14mm; border: 1px solid #111; padding: 2px 10px; font-weight: 600; }
  .void { position: absolute; top: 40%; left: 0; right: 0; text-align: center; font-size: 96px; color: rgba(200, 0, 0, .18); transform: rotate(-20deg); font-weight: 700; pointer-events: none; }
  .sign { display: flex; justify-content: space-around; margin-top: 40px; text-align: center; }
  .sign div { width: 40%; border-top: 1px dotted #333; padding-top: 4px; }
  @page { size: A4; margin: 0; }
  @media print { body { background: #fff; } .toolbar { display: none; } .page { margin: 0; box-shadow: none; page-break-after: always; } }
`;

const ABB_CSS = `
  body { font-family: 'Sarabun', 'Noto Sans Thai', 'Tahoma', sans-serif; margin: 0; background: #e8e8e8; font-size: 13px; }
  .page { background: #fff; width: 72mm; margin: 12px auto; padding: 4mm; position: relative; }
  .c { text-align: center; } .r { text-align: right; } table { width: 100%; border-collapse: collapse; }
  td { padding: 2px 0; vertical-align: top; } hr { border: 0; border-top: 1px dashed #333; margin: 6px 0; }
  .toolbar { text-align: center; padding: 12px; } .toolbar button { font: inherit; padding: 8px 20px; }
  .void { text-align: center; font-weight: 700; color: #c00; border: 2px solid #c00; margin: 6px 0; }
  @page { size: 80mm auto; margin: 0; }
  @media print { body { background: #fff; } .toolbar { display: none; } .page { margin: 0; } }
`;

function shell(title: string, css: string, body: string): string {
  return `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${css}</style></head><body>
<div class="toolbar"><button onclick="window.print()">พิมพ์ / บันทึกเป็น PDF</button></div>${body}</body></html>`;
}

type InvoiceDetail = Awaited<ReturnType<InvoicesService['loadDetail']>>;

function invoicePage(inv: InvoiceDetail, copyLabel: string): string {
  const s = inv.seller;
  const b = inv.buyer;
  const vatLine = inv.vatRegistered
    ? `<tr><td colspan="3" class="n">มูลค่าสินค้า (ไม่รวมภาษี)</td><td class="n">${formatBaht(inv.subtotalSatang)}</td></tr>
       <tr><td colspan="3" class="n">ภาษีมูลค่าเพิ่ม ${inv.vatRateBp / 100}%</td><td class="n">${formatBaht(inv.vatSatang)}</td></tr>`
    : '';
  const slips = inv.slips.filter((x) => !x.released);
  const slipTable = slips.length
    ? `<h3 style="margin:18px 0 6px">รายละเอียดใบสั่งน้ำมัน (${slips.length} ใบ)</h3>
       <table><tr><th>วันที่</th><th>กะ</th><th>ทะเบียนรถ</th><th>เลขที่ใบสั่ง</th><th>น้ำมัน</th><th class="n">ลิตร</th><th class="n">จำนวนเงิน</th></tr>
       ${slips
         .map(
           (x) => `<tr><td>${esc(thaiLongDate(x.businessDate))}</td><td>${x.shiftNo}</td><td>${esc(x.plate ?? '')}</td><td>${esc(x.slipNo ?? '')}</td>
           <td>${esc(x.fuelName)}</td><td class="n">${qty(x.litres)}</td><td class="n">${formatBaht(x.amountSatang)}</td></tr>`,
         )
         .join('')}</table>`
    : '';
  return `<div class="page">
  ${inv.status === 'cancelled' ? '<div class="void">ยกเลิก</div>' : ''}
  <div class="copy">${esc(copyLabel)}</div>
  <div class="row">
    <div>
      <h1>${esc(s.name)}</h1>
      <div>${esc(s.address ?? '')}</div>
      ${s.taxId ? `<div>เลขประจำตัวผู้เสียภาษี ${esc(formatTaxId(s.taxId))} · ${esc(s.branchLabel)}</div>` : ''}
    </div>
  </div>
  <div style="text-align:center;margin:16px 0 10px"><h1 style="font-size:26px">${esc(inv.title)}</h1></div>
  <div class="row" style="align-items:stretch">
    <div class="box" style="flex:1">
      <div class="muted">${inv.kind === 'credit_invoice' ? 'ลูกค้า' : 'ผู้ซื้อ'}</div>
      <div style="font-weight:600">${esc(b?.name ?? '')}</div>
      <div>${esc(b?.address ?? '')}</div>
      ${b?.taxId ? `<div>เลขประจำตัวผู้เสียภาษี ${esc(formatTaxId(b.taxId))}${b.branchNo ? ` · ${esc(b.branchLabel)}` : ''}</div>` : ''}
      ${inv.vehiclePlate ? `<div>ทะเบียนรถ ${esc(inv.vehiclePlate)}</div>` : ''}
    </div>
    <div class="box" style="width:62mm">
      <div>เลขที่ <b>${esc(inv.docNo)}</b></div>
      <div>วันที่ ${esc(thaiLongDate(inv.issueDate))}</div>
      ${inv.dueDate ? `<div>ครบกำหนดชำระ ${esc(thaiLongDate(inv.dueDate))}</div>` : ''}
    </div>
  </div>
  <table style="margin-top:12px">
    <tr><th style="width:8%">ลำดับ</th><th>รายการ</th><th class="n" style="width:18%">จำนวน (ลิตร)</th><th class="n" style="width:16%">ราคา/ลิตร</th><th class="n" style="width:18%">จำนวนเงิน</th></tr>
    ${inv.lines
      .map(
        (l) => `<tr><td class="n">${l.lineNo}</td><td>${esc(l.description)}</td><td class="n">${qty(l.quantity)}</td>
        <td class="n">${formatBaht(l.unitPriceSatang)}</td><td class="n">${formatBaht(l.amountSatang)}</td></tr>`,
      )
      .join('')}
  </table>
  <table style="margin-top:-1px">
    <tr><td rowspan="${inv.vatRegistered ? 3 : 1}" style="width:50%">(${esc(inv.totalText)})${inv.vatRegistered ? '<br><span class="muted">ราคาน้ำมันรวมภาษีมูลค่าเพิ่มแล้ว</span>' : ''}</td></tr>
    ${vatLine}
    <tr><td colspan="${inv.vatRegistered ? 3 : 1}" class="n"><b>รวมทั้งสิ้น</b></td><td class="n" style="width:18%"><b>${formatBaht(inv.totalSatang)}</b></td></tr>
  </table>
  ${inv.note ? `<p>หมายเหตุ: ${esc(inv.note)}</p>` : ''}
  ${inv.status === 'cancelled' ? `<p style="color:#c00">ยกเลิกเมื่อ ${esc(new Date(inv.cancelledAt!).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }))} เหตุผล: ${esc(inv.cancelReason)}</p>` : ''}
  ${slipTable}
  <div class="sign"><div>${inv.kind === 'credit_invoice' ? 'ผู้รับวางบิล' : 'ผู้รับสินค้า'}</div><div>ผู้มีอำนาจลงนาม / ผู้ออกเอกสาร (${esc(inv.issuedByName ?? '')})</div></div>
</div>`;
}

function abbPage(inv: InvoiceDetail): string {
  const s = inv.seller;
  return `<div class="page">
  <div class="c"><b>${esc(s.name)}</b><br>${esc(s.address ?? '')}<br>TAX ID ${esc(formatTaxId(s.taxId))} ${esc(s.branchLabel)}</div>
  <hr><div class="c"><b>${esc(inv.title)}</b></div>
  <div>เลขที่ ${esc(inv.docNo)}<br>วันที่ ${esc(thaiLongDate(inv.issueDate))}${inv.vehiclePlate ? `<br>ทะเบียน ${esc(inv.vehiclePlate)}` : ''}</div>
  ${inv.status === 'cancelled' ? '<div class="void">ยกเลิก</div>' : ''}
  <hr><table>${inv.lines
    .map((l) => `<tr><td>${esc(l.description)}<br>${qty(l.quantity)} ล. × ${formatBaht(l.unitPriceSatang)}</td><td class="r">${formatBaht(l.amountSatang)}</td></tr>`)
    .join('')}</table>
  <hr><table><tr><td><b>รวม</b></td><td class="r"><b>${formatBaht(inv.totalSatang)}</b></td></tr>
  <tr><td colspan="2">ราคานี้รวมภาษีมูลค่าเพิ่มแล้ว (VAT ${formatBaht(inv.vatSatang)})</td></tr></table>
  <hr><div class="c">ขอบคุณที่ใช้บริการ</div></div>`;
}

export function renderInvoice(inv: InvoiceDetail): string {
  if (inv.kind === 'abb') return shell(`${inv.title} ${inv.docNo}`, ABB_CSS, abbPage(inv));
  return shell(`${inv.title} ${inv.docNo}`, BASE_CSS, invoicePage(inv, 'ต้นฉบับ') + invoicePage(inv, 'สำเนา'));
}

type PaymentDetail = Awaited<ReturnType<InvoicesService['paymentDetail']>>;

const METHOD = { cash: 'เงินสด', transfer: 'โอนเงิน', cheque: 'เช็ค', card: 'บัตร', other: 'อื่น ๆ' } as Record<string, string>;

export function renderReceipt(p: PaymentDetail, seller: { name: string; address: string | null; taxId: string | null; branchLabel: string }): string {
  const page = (copy: string) => `<div class="page">
  ${p.status === 'cancelled' ? '<div class="void">ยกเลิก</div>' : ''}
  <div class="copy">${esc(copy)}</div>
  <h1>${esc(seller.name)}</h1><div>${esc(seller.address ?? '')}</div>
  ${seller.taxId ? `<div>เลขประจำตัวผู้เสียภาษี ${esc(formatTaxId(seller.taxId))} · ${esc(seller.branchLabel)}</div>` : ''}
  <div style="text-align:center;margin:16px 0 10px"><h1 style="font-size:26px">ใบเสร็จรับเงิน</h1></div>
  <div class="row"><div class="box" style="flex:1"><div class="muted">ได้รับเงินจาก</div><b>${esc(p.customer.name)}</b><div>${esc(p.customer.address ?? '')}</div>
  ${p.customer.taxId ? `<div>เลขประจำตัวผู้เสียภาษี ${esc(formatTaxId(p.customer.taxId))}${p.customer.branchNo ? ` · ${esc(p.customer.branchLabel)}` : ''}</div>` : ''}</div>
  <div class="box" style="width:62mm">เลขที่ <b>${esc(p.receiptNo)}</b><br>วันที่ ${esc(thaiLongDate(p.paidOn))}<br>ชำระโดย ${esc(METHOD[p.method] ?? p.method)}${p.reference ? `<br>อ้างอิง ${esc(p.reference)}` : ''}</div></div>
  <table style="margin-top:12px"><tr><th>ชำระค่า</th><th>วันที่ใบแจ้งหนี้</th><th class="n">ยอดใบแจ้งหนี้</th><th class="n">ชำระครั้งนี้</th></tr>
  ${p.allocations
    .map((a) => `<tr><td>${esc(a.docNo)}</td><td>${esc(thaiLongDate(a.issueDate))}</td><td class="n">${formatBaht(a.invoiceTotalSatang)}</td><td class="n">${formatBaht(a.amountSatang)}</td></tr>`)
    .join('')}
  <tr><td colspan="3" class="n"><b>รวม</b> (${esc(p.amountText)})</td><td class="n"><b>${formatBaht(p.amountSatang)}</b></td></tr></table>
  ${p.status === 'cancelled' ? `<p style="color:#c00">ยกเลิก: ${esc(p.cancelReason)}</p>` : ''}
  <div class="sign"><div>ผู้จ่ายเงิน</div><div>ผู้รับเงิน (${esc(p.recordedByName)})</div></div></div>`;
  return shell(`ใบเสร็จรับเงิน ${p.receiptNo}`, BASE_CSS, page('ต้นฉบับ') + page('สำเนา'));
}

export function renderSalesTax(r: Awaited<ReturnType<typeof buildSalesTax>>): string {
  const s = r.seller;
  const rows = [
    ...r.rows.map(
      (x) => `<tr><td class="n">${x.no}</td><td>${esc(thaiLongDate(x.date))}</td><td>${esc(x.docNo)}</td><td>${esc(x.buyerName)}${x.cancelled ? ' <b style="color:#c00">(ยกเลิก)</b>' : ''}</td>
      <td>${esc(formatTaxId(x.buyerTaxId))}</td><td>${esc(x.buyerBranch)}</td><td class="n">${formatBaht(x.subtotalSatang)}</td><td class="n">${formatBaht(x.vatSatang)}</td></tr>`,
    ),
    ...r.abbDaily.map(
      (a, i) => `<tr><td class="n">${r.rows.length + i + 1}</td><td>${esc(thaiLongDate(a.date))}</td><td>${esc(a.firstNo === a.lastNo ? a.firstNo : `${a.firstNo} – ${a.lastNo}`)}</td>
      <td>ใบกำกับภาษีอย่างย่อ ${a.count} ฉบับ${a.cancelled ? ` (ยกเลิก ${a.cancelled})` : ''}</td><td></td><td></td><td class="n">${formatBaht(a.subtotalSatang)}</td><td class="n">${formatBaht(a.vatSatang)}</td></tr>`,
    ),
  ].join('');
  const body = `<div class="page" style="width:297mm;min-height:210mm">
  <div style="text-align:center"><h1>รายงานภาษีขาย</h1><div>เดือนภาษี ${esc(r.monthLabel)}</div></div>
  <div class="row" style="margin:10px 0"><div>ชื่อผู้ประกอบการ <b>${esc(s.name)}</b><br>ชื่อสถานประกอบการ ${esc(s.stationName)}</div>
  <div>เลขประจำตัวผู้เสียภาษี ${esc(s.taxIdText)}<br>${esc(s.branchLabel)}</div></div>
  <table><tr><th>ลำดับ</th><th>วัน เดือน ปี</th><th>เลขที่</th><th>ชื่อผู้ซื้อสินค้า/ผู้รับบริการ</th><th>เลขประจำตัวผู้เสียภาษี</th><th>สถานประกอบการ</th><th class="n">มูลค่าสินค้า</th><th class="n">ภาษีมูลค่าเพิ่ม</th></tr>
  ${rows || '<tr><td colspan="8" style="text-align:center">ไม่มีเอกสารในเดือนนี้</td></tr>'}
  <tr><td colspan="6" class="n"><b>รวม</b></td><td class="n"><b>${formatBaht(r.totals.all.subtotalSatang)}</b></td><td class="n"><b>${formatBaht(r.totals.all.vatSatang)}</b></td></tr></table>
  <p class="muted">ยอดขายตามมิเตอร์ทั้งเดือน (รวม VAT) ${formatBaht(r.meterSales.totalSatang)} บาท · ภาษีขายที่คำนวณจากยอดขายทั้งเดือน ${formatBaht(r.meterSales.vatSatang)} บาท
  — ใช้ประกอบการยื่น ภ.พ.30 ร่วมกับนักบัญชี</p></div>`;
  return shell(`รายงานภาษีขาย ${r.monthLabel}`, BASE_CSS.replace('@page { size: A4; margin: 0; }', '@page { size: A4 landscape; margin: 0; }'), body);
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

const SalesTaxLinkBody = z.object({
  branchId: uuid,
  month: z.string().regex(/^\d{4}-\d{2}$/, 'เดือนต้องอยู่ในรูป YYYY-MM'),
  format: z.enum(['html', 'csv']).default('html'),
});

@Injectable()
export class PrintService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(InvoicesService) private readonly invoices: InvoicesService,
  ) {}

  private link(tenantId: string, resource: string, path: string) {
    const token = signResource(this.config.printSecret, tenantId, resource);
    const sep = path.includes('?') ? '&' : '?';
    return { path: `/api/v1${path}${sep}t=${encodeURIComponent(token)}`, expiresInSeconds: TTL_SECONDS };
  }

  invoiceLink(auth: AuthCtx, id: string) {
    return this.db.withTenant(auth, async (tx) => {
      const inv = await maybeOne<{ branch_id: string }>(tx, 'SELECT branch_id FROM tax_invoices WHERE id = $1', [id]);
      if (!inv) throw notFound('เอกสาร');
      await assertBranch(tx, auth, inv.branch_id);
      return this.link(auth.tenantId, `invoice:${id}`, `/print/tax-invoices/${id}`);
    });
  }

  receiptLink(auth: AuthCtx, id: string) {
    return this.db.withTenant(auth, async (tx) => {
      const p = await maybeOne<{ branch_id: string }>(tx, 'SELECT branch_id FROM customer_payments WHERE id = $1', [id]);
      if (!p) throw notFound('ใบเสร็จ');
      await assertBranch(tx, auth, p.branch_id);
      return this.link(auth.tenantId, `receipt:${id}`, `/print/receipts/${id}`);
    });
  }

  salesTaxLink(auth: AuthCtx, q: z.infer<typeof SalesTaxLinkBody>) {
    return this.db.withTenant(auth, async (tx) => {
      await assertBranch(tx, auth, q.branchId);
      return this.link(auth.tenantId, `sales-tax:${q.branchId}:${q.month}:${q.format}`, `/print/sales-tax?branchId=${q.branchId}&month=${q.month}&format=${q.format}`);
    });
  }

  salesTaxJson(auth: AuthCtx, branchId: string, month: string) {
    return salesTaxReport(this.db, auth, branchId, month);
  }

  async invoiceHtml(id: string, token: string) {
    const tenantId = verifyResource(this.config.printSecret, token, `invoice:${id}`);
    return this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      if (!(await maybeOne(tx, 'SELECT 1 FROM tax_invoices WHERE id = $1', [id]))) throw notFound('เอกสาร');
      return renderInvoice(await this.invoices.loadDetail(tx, id));
    });
  }

  async receiptHtml(id: string, token: string) {
    const tenantId = verifyResource(this.config.printSecret, token, `receipt:${id}`);
    return this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      if (!(await maybeOne(tx, 'SELECT 1 FROM customer_payments WHERE id = $1', [id]))) throw notFound('ใบเสร็จ');
      const p = await this.invoices.paymentDetail(tx, id);
      const s = await sellerInfo(tx, p.branchId);
      return renderReceipt(p, { name: s.name, address: s.address, taxId: s.taxId, branchLabel: taxBranchLabel(s.branchNo) });
    });
  }

  async salesTax(branchId: string, month: string, format: 'html' | 'csv', token: string) {
    const tenantId = verifyResource(this.config.printSecret, token, `sales-tax:${branchId}:${month}:${format}`);
    return this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const r = await buildSalesTax(tx, branchId, month);
      return format === 'csv' ? salesTaxCsv(r) : renderSalesTax(r);
    });
  }
}

@Controller()
export class PrintController {
  constructor(@Inject(PrintService) private readonly print: PrintService) {}

  @Post('tax-invoices/:id/print-link')
  invoiceLink(@CurrentAuth() auth: AuthCtx, @Param('id') id: string) {
    return this.print.invoiceLink(auth, parse(uuid, id));
  }

  @Post('payments/:id/print-link')
  @Roles('owner', 'manager')
  receiptLink(@CurrentAuth() auth: AuthCtx, @Param('id') id: string) {
    return this.print.receiptLink(auth, parse(uuid, id));
  }

  /** รายงานภาษีขายรายเดือน (ข้อมูลสำหรับแสดงในแอป) */
  @Get('reports/sales-tax')
  @Roles('owner', 'manager')
  salesTaxJson(@CurrentAuth() auth: AuthCtx, @Query() query: unknown) {
    const q = parse(SalesTaxLinkBody.omit({ format: true }), query);
    return this.print.salesTaxJson(auth, q.branchId, q.month);
  }

  @Post('reports/sales-tax/print-link')
  @Roles('owner', 'manager')
  salesTaxLink(@CurrentAuth() auth: AuthCtx, @Body() body: unknown) {
    return this.print.salesTaxLink(auth, parse(SalesTaxLinkBody, body));
  }

  @Public()
  @Get('print/tax-invoices/:id')
  @Header('Cache-Control', 'no-store')
  async invoiceHtml(@Param('id') id: string, @Query('t') t: string, @Res() reply: FastifyReply) {
    const html = await this.print.invoiceHtml(parse(uuid, id), String(t ?? ''));
    void reply.type('text/html; charset=utf-8').send(html);
  }

  @Public()
  @Get('print/receipts/:id')
  @Header('Cache-Control', 'no-store')
  async receiptHtml(@Param('id') id: string, @Query('t') t: string, @Res() reply: FastifyReply) {
    const html = await this.print.receiptHtml(parse(uuid, id), String(t ?? ''));
    void reply.type('text/html; charset=utf-8').send(html);
  }

  @Public()
  @Get('print/sales-tax')
  @Header('Cache-Control', 'no-store')
  async salesTax(@Query() query: unknown, @Res() reply: FastifyReply) {
    const q = parse(SalesTaxLinkBody.extend({ t: z.string() }), query);
    const out = await this.print.salesTax(q.branchId, q.month, q.format, q.t);
    if (q.format === 'csv') {
      void reply
        .type('text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="sales-tax-${q.month}.csv"`)
        .send(out);
    } else {
      void reply.type('text/html; charset=utf-8').send(out);
    }
  }
}
