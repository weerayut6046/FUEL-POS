import { Body, Controller, Inject, Injectable, Param, Post } from '@nestjs/common';
import { z } from 'zod';

import { AuthCtx, CurrentAuth, isManagerOrOwner } from '../auth/auth-context.js';
import { assertBranch, tenantNow } from '../common/access.js';
import { badRequest, conflict, notFound, unprocessable } from '../common/errors.js';
import { amountSatang, divRoundHalfUp, formatBaht, litresToMilli, milliToLitres } from '../common/units.js';
import { correctionFields, litres, parse, satang, text, uuid } from '../common/validation.js';
import { Db, many, maybeOne, one, Tx } from '../db/db.js';
import { enqueueNotification } from '../notify/outbox.js';
import { balanceOrEmpty, customerBalances } from './balances.js';

export interface CreditSaleRow {
  id: string;
  root_id: string;
  branch_id: string;
  shift_id: string;
  customer_id: string;
  customer_name: string;
  vehicle_id: string | null;
  plate: string | null;
  attendant_id: string;
  fuel_type_id: string;
  litres: string;
  price_satang: number;
  amount_satang: number;
  slip_no: string | null;
  odometer: number | null;
  photo_id: string | null;
  over_limit: boolean;
  voided: boolean;
  supersedes_id: string | null;
  reason: string | null;
  recorded_by: string;
  recorded_by_name: string;
  recorded_at: Date;
  is_current: boolean;
  invoiced: boolean;
}

export const creditSaleDto = (c: CreditSaleRow) => ({
  id: c.id,
  rootId: c.root_id,
  shiftId: c.shift_id,
  customerId: c.customer_id,
  customerName: c.customer_name,
  vehicleId: c.vehicle_id,
  plate: c.plate,
  attendantId: c.attendant_id,
  fuelTypeId: c.fuel_type_id,
  litres: c.litres,
  priceSatang: c.price_satang,
  amountSatang: c.amount_satang,
  slipNo: c.slip_no,
  odometer: c.odometer,
  photoId: c.photo_id,
  overLimit: c.over_limit,
  voided: c.voided,
  supersedesId: c.supersedes_id,
  reason: c.reason,
  recordedBy: c.recorded_by,
  recordedByName: c.recorded_by_name,
  recordedAt: c.recorded_at,
  current: c.is_current,
  invoiced: c.invoiced,
});

const SELECT = `
  SELECT c.*, cu.name AS customer_name, u.display_name AS recorded_by_name,
         NOT EXISTS (SELECT 1 FROM credit_sales s WHERE s.supersedes_id = c.id) AS is_current,
         EXISTS (SELECT 1 FROM tax_invoice_sources t WHERE t.credit_sale_root_id = c.root_id AND NOT t.released) AS invoiced
  FROM credit_sales c JOIN customers cu ON cu.id = c.customer_id JOIN users u ON u.id = c.recorded_by`;

/** ใบสั่งน้ำมันทั้งหมดของกะ (รวมประวัติการแก้ไข) */
export async function shiftCreditSales(tx: Tx, shiftId: string): Promise<CreditSaleRow[]> {
  return many<CreditSaleRow>(tx, `${SELECT} WHERE c.shift_id = $1 ORDER BY c.recorded_at, c.id`, [shiftId]);
}

/** ยอดใบสั่งน้ำมัน (ไม่รวมที่ยกเลิก) แยกตามพนักงาน — ใช้เทียบกับช่อง "เงินเชื่อ" ตอนปิดกะ */
export function creditSlipTotals(rows: CreditSaleRow[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!r.is_current || r.voided) continue;
    out.set(r.attendant_id, (out.get(r.attendant_id) ?? 0) + r.amount_satang);
  }
  return out;
}

const CreditSaleBody = z
  .object({
    id: uuid,
    customerId: uuid,
    vehicleId: uuid.nullish(),
    plate: text(20).nullish(),
    attendantId: uuid.nullish(),
    fuelTypeId: uuid,
    litres: litres.nullish(),
    amountSatang: satang.nullish(),
    slipNo: text(50).nullish(),
    odometer: z.number().int().min(0).max(9_999_999).nullish(),
    photoId: uuid.nullish(),
    voided: z.boolean().optional(),
    ...correctionFields,
  })
  .refine((b) => b.voided || (b.litres ? 1 : 0) + (b.amountSatang ? 1 : 0) === 1, {
    message: 'ระบุลิตร หรือ จำนวนเงิน อย่างใดอย่างหนึ่ง',
  });

type CreditSaleInput = z.infer<typeof CreditSaleBody>;

@Injectable()
export class CreditSalesService {
  constructor(@Inject(Db) private readonly db: Db) {}

  record(auth: AuthCtx, shiftId: string, input: CreditSaleInput) {
    return this.db.withTenant(auth, async (tx) => {
      const shift = await maybeOne<{ id: string; branch_id: string; status: string; business_date: string; shift_no: number }>(
        tx,
        'SELECT id, branch_id, status, business_date, shift_no FROM shifts WHERE id = $1 FOR UPDATE',
        [shiftId],
      );
      if (!shift) throw notFound('กะ');
      await assertBranch(tx, auth, shift.branch_id);

      const existing = await maybeOne<CreditSaleRow>(tx, `${SELECT} WHERE c.id = $1`, [input.id]);
      if (existing) {
        if (existing.shift_id !== shiftId) throw conflict('ID_CONFLICT', 'รหัสรายการซ้ำกับรายการอื่น');
        return { creditSale: creditSaleDto(existing), warnings: [] as string[] };
      }
      if (shift.status === 'approved') throw conflict('SHIFT_APPROVED', 'กะนี้ผู้จัดการยืนยันแล้ว ต้องเปิดกะกลับก่อนแก้ไข');
      if (shift.status === 'submitted' && !isManagerOrOwner(auth)) {
        throw conflict('SHIFT_SUBMITTED', 'กะนี้ส่งปิดแล้ว ให้ผู้จัดการเป็นผู้แก้ไข');
      }

      // แก้/ยกเลิก = ต่อสายจากหัวสายเดิม
      let rootId = input.id;
      let supersedesId: string | null = null;
      if (input.supersedesId) {
        const prev = await maybeOne<{ root_id: string; shift_id: string }>(tx, 'SELECT root_id, shift_id FROM credit_sales WHERE id = $1', [
          input.supersedesId,
        ]);
        if (!prev || prev.shift_id !== shiftId) throw notFound('ใบสั่งน้ำมันเดิมในกะนี้');
        const invoiced = await maybeOne(tx, 'SELECT 1 FROM tax_invoice_sources WHERE credit_sale_root_id = $1 AND NOT released', [prev.root_id]);
        if (invoiced) throw conflict('CREDIT_SALE_INVOICED', 'ใบสั่งน้ำมันนี้วางบิลแล้ว ต้องยกเลิกใบแจ้งหนี้ก่อนจึงจะแก้ได้');
        rootId = prev.root_id;
        supersedesId = (await one<{ id: string }>(tx, 'SELECT id FROM credit_sales_current WHERE root_id = $1', [prev.root_id])).id;
        if (!input.reason?.trim()) throw badRequest('REASON_REQUIRED', 'กรุณาระบุเหตุผลการแก้ไข');
      } else if (input.voided) {
        throw badRequest('NOTHING_TO_VOID', 'ยกเลิกได้เฉพาะรายการที่บันทึกแล้ว');
      }

      const customer = await maybeOne<{ id: string; name: string; is_credit: boolean; active: boolean; on_hold: boolean; credit_limit_satang: number | null }>(
        tx,
        'SELECT id, name, is_credit, active, on_hold, credit_limit_satang FROM customers WHERE id = $1',
        [input.customerId],
      );
      if (!customer) throw notFound('ลูกค้า');
      if (!customer.is_credit) throw unprocessable('NOT_CREDIT_CUSTOMER', `${customer.name} ไม่ได้เปิดเครดิต`);

      let plate = input.plate?.trim() || null;
      if (input.vehicleId) {
        const v = await maybeOne<{ plate: string; customer_id: string }>(tx, 'SELECT plate, customer_id FROM customer_vehicles WHERE id = $1', [
          input.vehicleId,
        ]);
        if (!v || v.customer_id !== customer.id) throw unprocessable('VEHICLE_MISMATCH', 'รถคันนี้ไม่ได้อยู่ในรายชื่อของลูกค้า');
        plate = v.plate;
      }

      // ราคาที่ตรึงไว้ในกะของชนิดน้ำมันนั้น
      const price = await maybeOne<{ price_satang: number }>(
        tx,
        'SELECT price_satang FROM shift_nozzles WHERE shift_id = $1 AND fuel_type_id = $2 LIMIT 1',
        [shiftId, input.fuelTypeId],
      );
      if (!price) throw unprocessable('FUEL_NOT_IN_SHIFT', 'กะนี้ไม่มีหัวจ่ายของน้ำมันชนิดนี้');
      let milli = 0;
      let amount = 0;
      if (!input.voided) {
        if (input.litres) {
          milli = litresToMilli(input.litres);
          amount = amountSatang(milli, price.price_satang);
        } else {
          amount = input.amountSatang!;
          milli = price.price_satang > 0 ? divRoundHalfUp(amount * 1000, price.price_satang) : 0;
        }
        if (milli <= 0 || amount <= 0) throw badRequest('INVALID_AMOUNT', 'จำนวนต้องมากกว่า 0');
      }

      // วงเงิน: ไม่ปฏิเสธ (น้ำมันออกไปแล้ว) แต่ทำเครื่องหมายและแจ้งเจ้าของ
      const warnings: string[] = [];
      let overLimit = false;
      if (!input.voided) {
        const { today } = await tenantNow(tx);
        const bal = balanceOrEmpty(await customerBalances(tx, today, [customer.id]), customer.id);
        // แก้รายการเดิม: หักยอดเดิมออกก่อน
        const prevAmount = supersedesId
          ? (await one<{ amount_satang: number; voided: boolean }>(tx, 'SELECT amount_satang, voided FROM credit_sales WHERE id = $1', [supersedesId]))
          : null;
        const owedAfter = bal.totalOwedSatang - (prevAmount && !prevAmount.voided ? prevAmount.amount_satang : 0) + amount;
        if (customer.credit_limit_satang !== null && owedAfter > customer.credit_limit_satang) {
          overLimit = true;
          warnings.push(`ยอดค้าง ${formatBaht(owedAfter)} บาท เกินวงเงิน ${formatBaht(customer.credit_limit_satang)} บาท`);
        }
        if (customer.on_hold) warnings.push(`${customer.name} ถูกระงับเครดิตอยู่`);
        if (warnings.length) {
          const branch = await one<{ name: string }>(tx, 'SELECT name FROM branches WHERE id = $1', [shift.branch_id]);
          await enqueueNotification(
            tx,
            auth.tenantId,
            `credit:${customer.id}:${input.id}`,
            'credit_limit',
            [`💳 ขายเชื่อเกินเงื่อนไข`, `${branch.name} · ${customer.name}${plate ? ` · ${plate}` : ''}`, `ครั้งนี้ ${formatBaht(amount)} บาท`, ...warnings].join('\n'),
          );
        }
      }

      await tx.query(
        `INSERT INTO credit_sales (id, tenant_id, root_id, branch_id, shift_id, customer_id, vehicle_id, plate, attendant_id,
           fuel_type_id, litres, price_satang, amount_satang, slip_no, odometer, photo_id, over_limit, voided,
           supersedes_id, reason, recorded_by, device_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
        [
          input.id,
          auth.tenantId,
          rootId,
          shift.branch_id,
          shiftId,
          customer.id,
          input.vehicleId ?? null,
          plate,
          input.attendantId ?? auth.userId,
          input.fuelTypeId,
          milliToLitres(milli),
          price.price_satang,
          amount,
          input.slipNo ?? null,
          input.odometer ?? null,
          input.photoId ?? null,
          overLimit,
          input.voided ?? false,
          supersedesId,
          supersedesId ? input.reason : null,
          auth.userId,
          input.deviceAt ?? null,
        ],
      );
      const row = await one<CreditSaleRow>(tx, `${SELECT} WHERE c.id = $1`, [input.id]);
      return { creditSale: creditSaleDto(row), warnings };
    });
  }
}

@Controller()
export class CreditSalesController {
  constructor(@Inject(CreditSalesService) private readonly sales: CreditSalesService) {}

  /** บันทึก/แก้/ยกเลิกใบสั่งน้ำมัน (ขายเชื่อ) ในกะ — id สร้างจากเครื่อง ส่งซ้ำได้ */
  @Post('shifts/:id/credit-sales')
  record(@CurrentAuth() auth: AuthCtx, @Param('id') id: string, @Body() body: unknown) {
    return this.sales.record(auth, parse(uuid, id), parse(CreditSaleBody, body));
  }
}
