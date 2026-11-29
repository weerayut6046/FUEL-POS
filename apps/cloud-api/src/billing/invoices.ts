import { Body, Controller, Get, Inject, Injectable, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';

import { AuthCtx, CurrentAuth, isManagerOrOwner, Roles } from '../auth/auth-context.js';
import { assertBranch, tenantNow } from '../common/access.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../common/errors.js';
import { amountSatang, divRoundHalfUp, litresToMilli, milliToLitres } from '../common/units.js';
import { isoDate, litres, parse, satang, text, uuid } from '../common/validation.js';
import { Db, many, maybeOne, one, Tx } from '../db/db.js';
import { pricesAt } from '../settings/catalog.service.js';
import { bahtText, DocType, splitVat, taxBranchLabel } from './money-text.js';
import { nextDocNo } from './sequences.js';

export const KIND_TITLE = {
  vat: { credit_invoice: 'ใบแจ้งหนี้/ใบกำกับภาษี', tax_invoice: 'ใบกำกับภาษี', abb: 'ใบกำกับภาษีอย่างย่อ' },
  novat: { credit_invoice: 'ใบแจ้งหนี้', tax_invoice: 'บิลเงินสด', abb: 'บิลเงินสด' },
} as const;

export type InvoiceKind = 'credit_invoice' | 'tax_invoice' | 'abb';

export interface InvoiceRow {
  id: string;
  branch_id: string;
  kind: InvoiceKind;
  doc_no: string;
  issue_date: string;
  customer_id: string | null;
  buyer_name: string | null;
  buyer_tax_id: string | null;
  buyer_branch_no: string | null;
  buyer_address: string | null;
  seller_name: string;
  seller_tax_id: string | null;
  seller_branch_no: string;
  seller_address: string | null;
  vat_registered: boolean;
  vat_rate_bp: number;
  subtotal_satang: number;
  vat_satang: number;
  total_satang: number;
  due_date: string | null;
  vehicle_plate: string | null;
  shift_id: string | null;
  note: string | null;
  status: 'issued' | 'cancelled';
  cancelled_at: Date | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  replaces_id: string | null;
  issued_by: string;
  issued_at: Date;
  issued_by_name?: string;
}

interface LineRow {
  line_no: number;
  fuel_type_id: string | null;
  description: string;
  quantity: string;
  unit_price_satang: number;
  amount_satang: number;
}

export function invoiceTitle(i: Pick<InvoiceRow, 'kind' | 'vat_registered'>): string {
  return KIND_TITLE[i.vat_registered ? 'vat' : 'novat'][i.kind];
}

export const invoiceDto = (i: InvoiceRow, extra: { paidSatang?: number } = {}) => ({
  id: i.id,
  branchId: i.branch_id,
  kind: i.kind,
  title: invoiceTitle(i),
  docNo: i.doc_no,
  issueDate: i.issue_date,
  customerId: i.customer_id,
  buyer: i.buyer_name
    ? { name: i.buyer_name, taxId: i.buyer_tax_id, branchNo: i.buyer_branch_no, branchLabel: taxBranchLabel(i.buyer_branch_no), address: i.buyer_address }
    : null,
  seller: {
    name: i.seller_name,
    taxId: i.seller_tax_id,
    branchNo: i.seller_branch_no,
    branchLabel: taxBranchLabel(i.seller_branch_no),
    address: i.seller_address,
  },
  vatRegistered: i.vat_registered,
  vatRateBp: i.vat_rate_bp,
  subtotalSatang: i.subtotal_satang,
  vatSatang: i.vat_satang,
  totalSatang: i.total_satang,
  totalText: bahtText(i.total_satang),
  dueDate: i.due_date,
  vehiclePlate: i.vehicle_plate,
  shiftId: i.shift_id,
  note: i.note,
  status: i.status,
  cancelledAt: i.cancelled_at,
  cancelReason: i.cancel_reason,
  replacesId: i.replaces_id,
  issuedBy: i.issued_by,
  issuedByName: i.issued_by_name ?? null,
  issuedAt: i.issued_at,
  ...(extra.paidSatang !== undefined
    ? { paidSatang: extra.paidSatang, outstandingSatang: i.status === 'issued' && i.kind === 'credit_invoice' ? i.total_satang - extra.paidSatang : 0 }
    : {}),
});

const lineDto = (l: LineRow) => ({
  lineNo: l.line_no,
  fuelTypeId: l.fuel_type_id,
  description: l.description,
  quantity: l.quantity,
  unitPriceSatang: l.unit_price_satang,
  amountSatang: l.amount_satang,
});

/** ข้อมูลผู้ขาย ณ วันที่ออกเอกสาร: ชื่อผู้ประกอบการของสาขา (ถ้ามี) หรือของลูกค้า */
export async function sellerInfo(tx: Tx, branchId: string) {
  const b = await one<{ name: string; address: string | null; tax_id: string | null; tax_branch_no: string; legal_name: string | null }>(
    tx,
    'SELECT name, address, tax_id, tax_branch_no, legal_name FROM branches WHERE id = $1',
    [branchId],
  );
  const s = await one<{ legal_name: string | null; tax_id: string | null; vat_registered: boolean; vat_rate_bp: number }>(
    tx,
    'SELECT legal_name, tax_id, vat_registered, vat_rate_bp FROM tenant_settings',
  );
  const t = await one<{ name: string }>(tx, 'SELECT name FROM tenants');
  return {
    name: b.legal_name || s.legal_name || t.name,
    stationName: b.name,
    taxId: b.tax_id || s.tax_id,
    branchNo: b.tax_branch_no,
    address: b.address,
    vatRegistered: s.vat_registered,
    vatRateBp: s.vat_rate_bp,
  };
}

const Item = z
  .object({
    fuelTypeId: uuid,
    litres: litres.nullish(),
    amountSatang: satang.nullish(),
    priceSatang: satang.nullish(),
  })
  .refine((i) => (i.litres ? 1 : 0) + (i.amountSatang ? 1 : 0) === 1, { message: 'ระบุลิตร หรือ จำนวนเงิน อย่างใดอย่างหนึ่ง' });

const Buyer = z.object({
  name: z.string().trim().min(1, 'กรุณากรอกชื่อผู้ซื้อ').max(200),
  taxId: z.string().trim().regex(/^\d{13}$/, 'เลขประจำตัวผู้เสียภาษีต้องมี 13 หลัก').nullish(),
  branchNo: z.string().trim().regex(/^\d{5}$/, 'เลขสาขาต้องมี 5 หลัก').nullish(),
  address: text(500).nullish(),
});

export const InvoiceBody = z.object({
  id: uuid,
  kind: z.enum(['credit_invoice', 'tax_invoice', 'abb']),
  branchId: uuid,
  issueDate: isoDate.optional(),
  customerId: uuid.nullish(),
  buyer: Buyer.nullish(),
  creditSaleIds: z.array(uuid).max(2000).optional(),
  items: z.array(Item).max(20).optional(),
  vehiclePlate: text(20).nullish(),
  shiftId: uuid.nullish(),
  note: text(500).nullish(),
  replacesId: uuid.nullish(),
});
type InvoiceInput = z.infer<typeof InvoiceBody>;

const CancelBody = z.object({ reason: z.string().trim().min(1, 'กรุณาระบุเหตุผล').max(500) });
const ListQuery = z.object({
  branchId: uuid,
  from: isoDate,
  to: isoDate,
  kind: z.enum(['credit_invoice', 'tax_invoice', 'abb']).optional(),
  status: z.enum(['issued', 'cancelled']).optional(),
  q: z.string().trim().max(100).optional(),
});

const PaymentBody = z.object({
  id: uuid,
  branchId: uuid,
  paidOn: isoDate,
  amountSatang: satang.refine((v) => v > 0, 'ยอดรับชำระต้องมากกว่า 0'),
  method: z.enum(['cash', 'transfer', 'cheque', 'card', 'other']),
  reference: text(100).nullish(),
  note: text(500).nullish(),
  /** ไม่ระบุ = ตัดใบแจ้งหนี้ที่ครบกำหนดก่อน */
  allocations: z.array(z.object({ invoiceId: uuid, amountSatang: satang.refine((v) => v > 0) })).max(500).optional(),
});

const SELECT_INVOICE = `SELECT i.*, u.display_name AS issued_by_name FROM tax_invoices i JOIN users u ON u.id = i.issued_by`;

@Injectable()
export class InvoicesService {
  constructor(@Inject(Db) private readonly db: Db) {}

  // ------------------------------------------------------------------ ออกเอกสาร

  create(auth: AuthCtx, input: InvoiceInput) {
    if (input.kind === 'credit_invoice' && !isManagerOrOwner(auth)) throw forbidden('เฉพาะผู้จัดการหรือเจ้าของที่วางบิลลูกค้าเครดิตได้');
    return this.db.withTenant(auth, async (tx) => {
      const existing = await maybeOne<InvoiceRow>(tx, 'SELECT * FROM tax_invoices WHERE id = $1', [input.id]);
      if (existing) {
        // ส่งซ้ำ → คืนฉบับเดิม (ไม่ออกเลขใหม่)
        if (existing.branch_id !== input.branchId || existing.kind !== input.kind) throw conflict('ID_CONFLICT', 'รหัสเอกสารซ้ำกับเอกสารอื่น');
        return this.loadDetail(tx, input.id);
      }
      await assertBranch(tx, auth, input.branchId);
      const seller = await sellerInfo(tx, input.branchId);
      if (input.kind === 'abb' && !seller.vatRegistered) {
        throw unprocessable('NOT_VAT_REGISTERED', 'กิจการที่ไม่ได้จด VAT ออกใบกำกับภาษีอย่างย่อไม่ได้');
      }
      if (seller.vatRegistered && !seller.taxId) {
        throw unprocessable('SELLER_TAX_ID_REQUIRED', 'ยังไม่ได้ตั้งเลขประจำตัวผู้เสียภาษีของกิจการ (ตั้งค่า → ผู้ประกอบการและภาษี)');
      }

      // วันที่เอกสาร: ไม่ล่วงหน้า ไม่ย้อนเกิน 7 วัน และไม่ย้อนก่อนเอกสารฉบับล่าสุดของชุดเลขเดียวกัน (เลขกับวันที่ต้องเรียงกัน)
      const { today } = await tenantNow(tx);
      const issueDate = input.issueDate ?? today;
      const minDate = (await one<{ d: string }>(tx, 'SELECT ($1::date - 7)::date AS d', [today])).d;
      if (issueDate > today || issueDate < minDate) throw badRequest('INVALID_ISSUE_DATE', 'วันที่เอกสารต้องไม่ล่วงหน้าและย้อนหลังได้ไม่เกิน 7 วัน');
      const last = await maybeOne<{ d: string }>(
        tx,
        'SELECT max(issue_date) AS d FROM tax_invoices WHERE branch_id = $1 AND kind = $2 AND date_part($3, issue_date) = date_part($3, $4::date)',
        [input.branchId, input.kind, 'year', issueDate],
      );
      if (last?.d && issueDate < last.d) {
        throw badRequest('ISSUE_DATE_BEFORE_LAST', `วันที่เอกสารต้องไม่ก่อนฉบับล่าสุด (${last.d}) เพื่อให้เลขที่เรียงตามวันที่`);
      }

      // ผู้ซื้อ
      let customer: { id: string; name: string; tax_id: string | null; tax_branch_no: string | null; address: string | null; credit_days: number; is_credit: boolean } | null = null;
      if (input.customerId) {
        customer = await maybeOne(tx, 'SELECT id, name, tax_id, tax_branch_no, address, credit_days, is_credit FROM customers WHERE id = $1', [input.customerId]);
        if (!customer) throw notFound('ลูกค้า');
      }
      const buyer =
        input.kind === 'abb'
          ? null
          : customer
            ? { name: customer.name, taxId: customer.tax_id, branchNo: customer.tax_branch_no, address: customer.address }
            : input.buyer
              ? { name: input.buyer.name, taxId: input.buyer.taxId ?? null, branchNo: input.buyer.branchNo ?? null, address: input.buyer.address ?? null }
              : null;
      if (input.kind !== 'abb') {
        if (!buyer) throw badRequest('BUYER_REQUIRED', 'กรุณาระบุผู้ซื้อ');
        if (seller.vatRegistered && !buyer.address?.trim()) {
          throw unprocessable('BUYER_ADDRESS_REQUIRED', 'ใบกำกับภาษีเต็มรูปต้องมีชื่อและที่อยู่ของผู้ซื้อ');
        }
      }

      // รายการสินค้า
      const fuelRows = await many<{ id: string; name: string }>(tx, 'SELECT id, name FROM fuel_types ORDER BY sort_order, code');
      const fuels = new Map(fuelRows.map((f) => [f.id, f.name]));
      // ลำดับบรรทัดในเอกสาร = ลำดับชนิดน้ำมันในตั้งค่า (เหมือนป้ายราคา) แล้วตามราคา — ไม่ขึ้นกับลำดับที่ฐานข้อมูลคืนมา
      const fuelRank = new Map(fuelRows.map((f, i) => [f.id, i]));
      const lines: { fuelTypeId: string | null; description: string; milli: number; price: number; amount: number }[] = [];
      let sourceRoots: string[] = [];
      let dueDate: string | null = null;
      let plate = input.vehiclePlate ?? null;

      if (input.kind === 'credit_invoice') {
        if (!customer) throw badRequest('CUSTOMER_REQUIRED', 'ต้องเลือกลูกค้าเครดิต');
        if (!input.creditSaleIds?.length) throw badRequest('NO_CREDIT_SALES', 'เลือกใบสั่งน้ำมันที่จะวางบิลอย่างน้อย 1 ใบ');
        // ล็อกลูกค้าไว้ กันสองเครื่องวางบิลชุดเดียวกันพร้อมกัน (unique index กันซ้ำอีกชั้น)
        await tx.query('SELECT 1 FROM customers WHERE id = $1 FOR UPDATE', [customer.id]);
        const sales = await many<{ id: string; root_id: string; customer_id: string; voided: boolean; fuel_type_id: string; litres: string; price_satang: number; amount_satang: number; plate: string | null; is_current: boolean; invoiced: boolean }>(
          tx,
          `SELECT c.id, c.root_id, c.customer_id, c.voided, c.fuel_type_id, c.litres, c.price_satang, c.amount_satang, c.plate,
                  NOT EXISTS (SELECT 1 FROM credit_sales s WHERE s.supersedes_id = c.id) AS is_current,
                  EXISTS (SELECT 1 FROM tax_invoice_sources t WHERE t.credit_sale_root_id = c.root_id AND NOT t.released) AS invoiced
           FROM credit_sales c WHERE c.id = ANY($1::uuid[]) ORDER BY c.recorded_at, c.id`,
          [input.creditSaleIds],
        );
        if (sales.length !== new Set(input.creditSaleIds).size) throw notFound('ใบสั่งน้ำมันบางใบ');
        for (const s of sales) {
          if (s.customer_id !== customer.id) throw unprocessable('CUSTOMER_MISMATCH', 'มีใบสั่งน้ำมันของลูกค้ารายอื่นปนอยู่');
          if (!s.is_current || s.voided) throw conflict('CREDIT_SALE_CHANGED', 'มีใบสั่งน้ำมันที่ถูกแก้ไขหรือยกเลิกไปแล้ว กรุณาโหลดใหม่');
          if (s.invoiced) throw conflict('ALREADY_INVOICED', 'มีใบสั่งน้ำมันที่วางบิลไปแล้ว');
        }
        // รวมบรรทัดตามชนิดน้ำมันและราคา
        const group = new Map<string, { fuelTypeId: string; milli: number; price: number; amount: number }>();
        for (const s of sales) {
          const key = `${s.fuel_type_id}|${s.price_satang}`;
          const g = group.get(key) ?? { fuelTypeId: s.fuel_type_id, milli: 0, price: s.price_satang, amount: 0 };
          g.milli += litresToMilli(s.litres);
          g.amount += s.amount_satang;
          group.set(key, g);
        }
        const groups = [...group.values()].sort(
          (a, b) => (fuelRank.get(a.fuelTypeId) ?? 0) - (fuelRank.get(b.fuelTypeId) ?? 0) || a.price - b.price,
        );
        for (const g of groups) lines.push({ ...g, description: fuels.get(g.fuelTypeId) ?? 'น้ำมันเชื้อเพลิง' });
        sourceRoots = sales.map((s) => s.root_id);
        dueDate = (await one<{ d: string }>(tx, 'SELECT ($1::date + $2::int)::date AS d', [issueDate, customer.credit_days])).d;
        const plates = [...new Set(sales.map((s) => s.plate).filter(Boolean))];
        plate = plates.length === 1 ? plates[0]! : null;
      } else {
        if (!input.items?.length) throw badRequest('NO_ITEMS', 'กรุณาระบุรายการน้ำมัน');
        const prices = await pricesAt(tx, input.branchId);
        for (const it of input.items) {
          const name = fuels.get(it.fuelTypeId);
          if (!name) throw notFound('ชนิดน้ำมัน');
          const price = it.priceSatang ?? prices.get(it.fuelTypeId);
          if (!price) throw unprocessable('NO_PRICE', `ยังไม่ได้ตั้งราคา ${name}`);
          let milli: number;
          let amount: number;
          if (it.litres) {
            milli = litresToMilli(it.litres);
            amount = amountSatang(milli, price);
          } else {
            amount = it.amountSatang!;
            milli = divRoundHalfUp(amount * 1000, price);
          }
          if (milli <= 0 || amount <= 0) throw badRequest('INVALID_AMOUNT', 'จำนวนต้องมากกว่า 0');
          lines.push({ fuelTypeId: it.fuelTypeId, description: name, milli, price, amount });
        }
      }

      if (input.replacesId) {
        const old = await maybeOne<InvoiceRow>(tx, 'SELECT * FROM tax_invoices WHERE id = $1', [input.replacesId]);
        if (!old || old.status !== 'cancelled' || old.kind !== input.kind || old.branch_id !== input.branchId) {
          throw unprocessable('INVALID_REPLACES', 'ออกแทนได้เฉพาะเอกสารประเภทเดียวกันที่ยกเลิกแล้ว');
        }
      }

      const total = lines.reduce((a, l) => a + l.amount, 0);
      const { subtotalSatang, vatSatang } = splitVat(total, seller.vatRateBp, seller.vatRegistered);
      const docNo = await nextDocNo(tx, auth.tenantId, input.branchId, input.kind as DocType, issueDate);

      await tx.query(
        `INSERT INTO tax_invoices (id, tenant_id, branch_id, kind, doc_no, issue_date, customer_id,
           buyer_name, buyer_tax_id, buyer_branch_no, buyer_address,
           seller_name, seller_tax_id, seller_branch_no, seller_address, vat_registered, vat_rate_bp,
           subtotal_satang, vat_satang, total_satang, due_date, vehicle_plate, shift_id, note, replaces_id, issued_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)`,
        [
          input.id,
          auth.tenantId,
          input.branchId,
          input.kind,
          docNo,
          issueDate,
          customer?.id ?? null,
          buyer?.name ?? null,
          buyer?.taxId ?? null,
          buyer?.branchNo ?? null,
          buyer?.address ?? null,
          seller.name,
          seller.taxId,
          seller.branchNo,
          seller.address,
          seller.vatRegistered,
          seller.vatRateBp,
          subtotalSatang,
          vatSatang,
          total,
          dueDate,
          plate,
          input.shiftId ?? null,
          input.note ?? null,
          input.replacesId ?? null,
          auth.userId,
        ],
      );
      for (const [i, l] of lines.entries()) {
        await tx.query(
          `INSERT INTO tax_invoice_lines (tenant_id, invoice_id, line_no, fuel_type_id, description, quantity, unit_price_satang, amount_satang)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [auth.tenantId, input.id, i + 1, l.fuelTypeId, l.description, milliToLitres(l.milli), l.price, l.amount],
        );
      }
      for (const root of sourceRoots) {
        await tx.query('INSERT INTO tax_invoice_sources (tenant_id, invoice_id, credit_sale_root_id) VALUES ($1, $2, $3)', [
          auth.tenantId,
          input.id,
          root,
        ]);
      }
      return this.loadDetail(tx, input.id);
    });
  }

  /** ยกเลิกเอกสาร (ผู้จัดการ/เจ้าของ) — เลขที่ยังคงอยู่ ใบสั่งน้ำมันกลับไปรอวางบิล */
  cancel(auth: AuthCtx, id: string, reason: string) {
    if (!isManagerOrOwner(auth)) throw forbidden('เฉพาะผู้จัดการหรือเจ้าของที่ยกเลิกเอกสารได้');
    return this.db.withTenant(auth, async (tx) => {
      const inv = await maybeOne<InvoiceRow>(tx, 'SELECT * FROM tax_invoices WHERE id = $1 FOR UPDATE', [id]);
      if (!inv) throw notFound('เอกสาร');
      await assertBranch(tx, auth, inv.branch_id);
      if (inv.status === 'cancelled') return this.loadDetail(tx, id);
      const paid = await maybeOne(
        tx,
        `SELECT 1 FROM payment_allocations a JOIN customer_payments p ON p.id = a.payment_id
         WHERE a.invoice_id = $1 AND p.status = 'issued'`,
        [id],
      );
      if (paid) throw conflict('INVOICE_HAS_PAYMENTS', 'ใบแจ้งหนี้นี้มีการรับชำระแล้ว ต้องยกเลิกใบเสร็จก่อน');
      await tx.query(
        `UPDATE tax_invoices SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = $3 WHERE id = $1`,
        [id, auth.userId, reason],
      );
      await tx.query('UPDATE tax_invoice_sources SET released = true WHERE invoice_id = $1', [id]);
      return this.loadDetail(tx, id);
    });
  }

  // ------------------------------------------------------------------ อ่าน

  list(auth: AuthCtx, q: z.infer<typeof ListQuery>) {
    return this.db.withTenant(auth, async (tx) => {
      await assertBranch(tx, auth, q.branchId);
      const rows = await many<InvoiceRow & { paid_satang: number }>(
        tx,
        `SELECT i.*, u.display_name AS issued_by_name, b.paid_satang
         FROM tax_invoices i JOIN users u ON u.id = i.issued_by JOIN invoice_balances b ON b.invoice_id = i.id
         WHERE i.branch_id = $1 AND i.issue_date BETWEEN $2 AND $3
           AND ($4::text IS NULL OR i.kind = $4) AND ($5::text IS NULL OR i.status = $5)
           AND ($6::text IS NULL OR i.doc_no ILIKE '%' || $6 || '%' OR i.buyer_name ILIKE '%' || $6 || '%' OR i.vehicle_plate ILIKE '%' || $6 || '%')
         ORDER BY i.issue_date DESC, i.issued_at DESC LIMIT 1000`,
        [q.branchId, q.from, q.to, q.kind ?? null, q.status ?? null, q.q || null],
      );
      return rows.map((r) => invoiceDto(r, { paidSatang: r.paid_satang }));
    });
  }

  detail(auth: AuthCtx, id: string) {
    return this.db.withTenant(auth, async (tx) => {
      const inv = await maybeOne<{ branch_id: string }>(tx, 'SELECT branch_id FROM tax_invoices WHERE id = $1', [id]);
      if (!inv) throw notFound('เอกสาร');
      await assertBranch(tx, auth, inv.branch_id);
      return this.loadDetail(tx, id);
    });
  }

  async loadDetail(tx: Tx, id: string) {
    const inv = await one<InvoiceRow>(tx, `${SELECT_INVOICE} WHERE i.id = $1`, [id]);
    const lines = await many<LineRow>(tx, 'SELECT * FROM tax_invoice_lines WHERE invoice_id = $1 ORDER BY line_no', [id]);
    const bal = await one<{ paid_satang: number }>(tx, 'SELECT paid_satang FROM invoice_balances WHERE invoice_id = $1', [id]);
    const slips = await many<{
      id: string;
      business_date: string;
      shift_no: number;
      plate: string | null;
      slip_no: string | null;
      fuel_name: string;
      litres: string;
      price_satang: number;
      amount_satang: number;
      released: boolean;
    }>(
      tx,
      `SELECT c.id, s.business_date, s.shift_no, c.plate, c.slip_no, f.name AS fuel_name, c.litres, c.price_satang, c.amount_satang, t.released
       FROM tax_invoice_sources t
       JOIN credit_sales_current c ON c.root_id = t.credit_sale_root_id
       JOIN shifts s ON s.id = c.shift_id JOIN fuel_types f ON f.id = c.fuel_type_id
       WHERE t.invoice_id = $1 ORDER BY s.business_date, s.shift_no, c.recorded_at`,
      [id],
    );
    const payments = await many<{ id: string; receipt_no: string; paid_on: string; amount_satang: number; status: string }>(
      tx,
      `SELECT p.id, p.receipt_no, p.paid_on, a.amount_satang, p.status
       FROM payment_allocations a JOIN customer_payments p ON p.id = a.payment_id WHERE a.invoice_id = $1 ORDER BY p.paid_on`,
      [id],
    );
    return {
      ...invoiceDto(inv, { paidSatang: bal.paid_satang }),
      lines: lines.map(lineDto),
      slips: slips.map((s) => ({
        id: s.id,
        businessDate: s.business_date,
        shiftNo: s.shift_no,
        plate: s.plate,
        slipNo: s.slip_no,
        fuelName: s.fuel_name,
        litres: s.litres,
        priceSatang: s.price_satang,
        amountSatang: s.amount_satang,
        released: s.released,
      })),
      payments: payments.map((p) => ({ id: p.id, receiptNo: p.receipt_no, paidOn: p.paid_on, amountSatang: p.amount_satang, status: p.status })),
    };
  }

  // ------------------------------------------------------------------ รับชำระ

  createPayment(auth: AuthCtx, customerId: string, input: z.infer<typeof PaymentBody>) {
    return this.db.withTenant(auth, async (tx) => {
      const existing = await maybeOne<{ id: string; customer_id: string }>(tx, 'SELECT id, customer_id FROM customer_payments WHERE id = $1', [input.id]);
      if (existing) {
        if (existing.customer_id !== customerId) throw conflict('ID_CONFLICT', 'รหัสรายการซ้ำกับรายการอื่น');
        return this.paymentDetail(tx, input.id);
      }
      await assertBranch(tx, auth, input.branchId);
      if (!(await maybeOne(tx, 'SELECT 1 FROM customers WHERE id = $1 FOR UPDATE', [customerId]))) throw notFound('ลูกค้า');
      const { today } = await tenantNow(tx);
      if (input.paidOn > today) throw badRequest('FUTURE_DATE', 'วันที่รับชำระต้องไม่ล่วงหน้า');

      const open = await many<{ invoice_id: string; total_satang: number; paid_satang: number; due_date: string | null; issue_date: string }>(
        tx,
        `SELECT invoice_id, total_satang, paid_satang, due_date, issue_date FROM invoice_balances
         WHERE customer_id = $1 AND kind = 'credit_invoice' AND status = 'issued' AND total_satang > paid_satang
         ORDER BY due_date NULLS LAST, issue_date`,
        [customerId],
      );
      const outstanding = new Map(open.map((o) => [o.invoice_id, o.total_satang - o.paid_satang]));
      let allocations: { invoiceId: string; amountSatang: number }[];
      if (input.allocations?.length) {
        allocations = input.allocations;
        for (const a of allocations) {
          const left = outstanding.get(a.invoiceId);
          if (left === undefined) throw unprocessable('INVOICE_NOT_OPEN', 'ตัดชำระได้เฉพาะใบแจ้งหนี้ที่ยังค้างของลูกค้ารายนี้');
          if (a.amountSatang > left) throw unprocessable('OVER_ALLOCATION', 'ยอดที่ตัดเกินยอดค้างของใบแจ้งหนี้');
        }
        if (allocations.reduce((s, a) => s + a.amountSatang, 0) !== input.amountSatang) {
          throw badRequest('ALLOCATION_MISMATCH', 'ยอดที่ตัดรวมต้องเท่ากับยอดรับชำระ');
        }
      } else {
        // ตัดใบที่ครบกำหนดก่อน
        let left = input.amountSatang;
        allocations = [];
        for (const o of open) {
          if (left <= 0) break;
          const take = Math.min(left, o.total_satang - o.paid_satang);
          allocations.push({ invoiceId: o.invoice_id, amountSatang: take });
          left -= take;
        }
        if (left > 0) throw unprocessable('OVERPAYMENT', 'ยอดรับชำระมากกว่ายอดค้างของใบแจ้งหนี้ทั้งหมด (วางบิลก่อนรับชำระ)');
      }

      const receiptNo = await nextDocNo(tx, auth.tenantId, input.branchId, 'receipt', input.paidOn);
      await tx.query(
        `INSERT INTO customer_payments (id, tenant_id, branch_id, customer_id, receipt_no, paid_on, amount_satang, method, reference, note, recorded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [input.id, auth.tenantId, input.branchId, customerId, receiptNo, input.paidOn, input.amountSatang, input.method, input.reference ?? null, input.note ?? null, auth.userId],
      );
      for (const a of allocations) {
        await tx.query('INSERT INTO payment_allocations (tenant_id, payment_id, invoice_id, amount_satang) VALUES ($1, $2, $3, $4)', [
          auth.tenantId,
          input.id,
          a.invoiceId,
          a.amountSatang,
        ]);
      }
      return this.paymentDetail(tx, input.id);
    });
  }

  cancelPayment(auth: AuthCtx, id: string, reason: string) {
    return this.db.withTenant(auth, async (tx) => {
      const p = await maybeOne<{ branch_id: string; status: string }>(tx, 'SELECT branch_id, status FROM customer_payments WHERE id = $1 FOR UPDATE', [id]);
      if (!p) throw notFound('ใบเสร็จ');
      await assertBranch(tx, auth, p.branch_id);
      if (p.status === 'issued') {
        await tx.query(
          `UPDATE customer_payments SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = $3 WHERE id = $1`,
          [id, auth.userId, reason],
        );
      }
      return this.paymentDetail(tx, id);
    });
  }

  paymentGet(auth: AuthCtx, id: string) {
    return this.db.withTenant(auth, async (tx) => {
      const p = await maybeOne<{ branch_id: string }>(tx, 'SELECT branch_id FROM customer_payments WHERE id = $1', [id]);
      if (!p) throw notFound('ใบเสร็จ');
      await assertBranch(tx, auth, p.branch_id);
      return this.paymentDetail(tx, id);
    });
  }

  async paymentDetail(tx: Tx, id: string) {
    const p = await one<{
      id: string;
      branch_id: string;
      customer_id: string;
      customer_name: string;
      customer_tax_id: string | null;
      customer_branch_no: string | null;
      customer_address: string | null;
      receipt_no: string;
      paid_on: string;
      amount_satang: number;
      method: string;
      reference: string | null;
      note: string | null;
      status: string;
      cancel_reason: string | null;
      recorded_by_name: string;
      recorded_at: Date;
    }>(
      tx,
      `SELECT p.*, c.name AS customer_name, c.tax_id AS customer_tax_id, c.tax_branch_no AS customer_branch_no,
              c.address AS customer_address, u.display_name AS recorded_by_name
       FROM customer_payments p JOIN customers c ON c.id = p.customer_id JOIN users u ON u.id = p.recorded_by WHERE p.id = $1`,
      [id],
    );
    const allocations = await many<{ invoice_id: string; doc_no: string; issue_date: string; amount_satang: number; total_satang: number }>(
      tx,
      `SELECT a.invoice_id, i.doc_no, i.issue_date, a.amount_satang, i.total_satang
       FROM payment_allocations a JOIN tax_invoices i ON i.id = a.invoice_id WHERE a.payment_id = $1 ORDER BY i.issue_date, i.doc_no`,
      [id],
    );
    return {
      id: p.id,
      branchId: p.branch_id,
      customerId: p.customer_id,
      customer: { name: p.customer_name, taxId: p.customer_tax_id, branchNo: p.customer_branch_no, branchLabel: taxBranchLabel(p.customer_branch_no), address: p.customer_address },
      receiptNo: p.receipt_no,
      paidOn: p.paid_on,
      amountSatang: p.amount_satang,
      amountText: bahtText(p.amount_satang),
      method: p.method,
      reference: p.reference,
      note: p.note,
      status: p.status,
      cancelReason: p.cancel_reason,
      recordedByName: p.recorded_by_name,
      recordedAt: p.recorded_at,
      allocations: allocations.map((a) => ({
        invoiceId: a.invoice_id,
        docNo: a.doc_no,
        issueDate: a.issue_date,
        amountSatang: a.amount_satang,
        invoiceTotalSatang: a.total_satang,
      })),
    };
  }
}

@Controller()
export class InvoicesController {
  constructor(@Inject(InvoicesService) private readonly invoices: InvoicesService) {}

  @Post('tax-invoices')
  create(@CurrentAuth() auth: AuthCtx, @Body() body: unknown) {
    return this.invoices.create(auth, parse(InvoiceBody, body));
  }

  @Get('tax-invoices')
  list(@CurrentAuth() auth: AuthCtx, @Query() query: unknown) {
    return this.invoices.list(auth, parse(ListQuery, query));
  }

  @Get('tax-invoices/:id')
  detail(@CurrentAuth() auth: AuthCtx, @Param('id') id: string) {
    return this.invoices.detail(auth, parse(uuid, id));
  }

  @Post('tax-invoices/:id/cancel')
  cancel(@CurrentAuth() auth: AuthCtx, @Param('id') id: string, @Body() body: unknown) {
    return this.invoices.cancel(auth, parse(uuid, id), parse(CancelBody, body).reason);
  }

  @Post('customers/:id/payments')
  @Roles('owner', 'manager')
  createPayment(@CurrentAuth() auth: AuthCtx, @Param('id') id: string, @Body() body: unknown) {
    return this.invoices.createPayment(auth, parse(uuid, id), parse(PaymentBody, body));
  }

  @Get('payments/:id')
  @Roles('owner', 'manager')
  payment(@CurrentAuth() auth: AuthCtx, @Param('id') id: string) {
    return this.invoices.paymentGet(auth, parse(uuid, id));
  }

  @Post('payments/:id/cancel')
  @Roles('owner', 'manager')
  cancelPayment(@CurrentAuth() auth: AuthCtx, @Param('id') id: string, @Body() body: unknown) {
    return this.invoices.cancelPayment(auth, parse(uuid, id), parse(CancelBody, body).reason);
  }
}
