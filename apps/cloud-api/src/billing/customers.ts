import { Body, Controller, Get, Inject, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';

import { AuthCtx, CurrentAuth, isManagerOrOwner, Roles } from '../auth/auth-context.js';
import { tenantNow } from '../common/access.js';
import { forbidden, notFound } from '../common/errors.js';
import { parse, satang, text, uuid } from '../common/validation.js';
import { Db, many, maybeOne, one, Tx } from '../db/db.js';
import { balanceOrEmpty, CustomerBalance, customerBalances } from './balances.js';

export interface CustomerRow {
  id: string;
  code: string;
  name: string;
  tax_id: string | null;
  tax_branch_no: string | null;
  address: string | null;
  phone: string | null;
  contact_name: string | null;
  email: string | null;
  is_credit: boolean;
  credit_limit_satang: number | null;
  credit_days: number;
  on_hold: boolean;
  active: boolean;
  note: string | null;
}

interface VehicleRow {
  id: string;
  customer_id: string;
  plate: string;
  province: string | null;
  note: string | null;
  active: boolean;
}

export const customerDto = (c: CustomerRow) => ({
  id: c.id,
  code: c.code,
  name: c.name,
  taxId: c.tax_id,
  taxBranchNo: c.tax_branch_no,
  address: c.address,
  phone: c.phone,
  contactName: c.contact_name,
  email: c.email,
  isCredit: c.is_credit,
  creditLimitSatang: c.credit_limit_satang,
  creditDays: c.credit_days,
  onHold: c.on_hold,
  active: c.active,
  note: c.note,
});

const vehicleDto = (v: VehicleRow) => ({ id: v.id, customerId: v.customer_id, plate: v.plate, province: v.province, note: v.note, active: v.active });

export function balanceDto(b: CustomerBalance, limit: number | null) {
  return {
    unbilledSatang: b.unbilledSatang,
    unbilledCount: b.unbilledCount,
    billedOutstandingSatang: b.billedOutstandingSatang,
    overdueSatang: b.overdueSatang,
    aging: { d1to30: b.overdue1to30, d31to60: b.overdue31to60, d61plus: b.overdue61plus },
    oldestDueDate: b.oldestDueDate,
    totalOwedSatang: b.totalOwedSatang,
    availableSatang: limit === null ? null : limit - b.totalOwedSatang,
    overLimit: limit !== null && b.totalOwedSatang > limit,
  };
}

const taxId = z.string().trim().regex(/^\d{13}$/, 'เลขประจำตัวผู้เสียภาษีต้องมี 13 หลัก');
const branchNo = z.string().trim().regex(/^\d{5}$/, 'เลขสาขาต้องมี 5 หลัก (00000 = สำนักงานใหญ่)');

export const CustomerBody = z.object({
  code: z.string().trim().min(1, 'กรุณากรอกรหัสลูกค้า').max(20),
  name: z.string().trim().min(1, 'กรุณากรอกชื่อ').max(200),
  taxId: taxId.nullish(),
  taxBranchNo: branchNo.nullish(),
  address: text(500).nullish(),
  phone: text(30).nullish(),
  contactName: text(100).nullish(),
  email: z.email({ message: 'อีเมลไม่ถูกต้อง' }).nullish(),
  isCredit: z.boolean().optional(),
  creditLimitSatang: satang.nullish(),
  creditDays: z.number().int().min(0).max(365).optional(),
  onHold: z.boolean().optional(),
  note: text(500).nullish(),
});
const CustomerPatch = CustomerBody.partial().extend({ active: z.boolean().optional() });
const VehicleBody = z.object({
  plate: z.string().trim().min(1, 'กรุณากรอกทะเบียนรถ').max(20),
  province: text(50).nullish(),
  note: text(200).nullish(),
});
const VehiclePatch = VehicleBody.partial().extend({ active: z.boolean().optional() });
const ListQuery = z.object({ q: z.string().trim().max(100).optional(), credit: z.enum(['true', 'false']).optional() });

type CustomerInput = z.infer<typeof CustomerBody>;

/** ข้อมูลลูกค้าเครดิตที่แอปหน้าลานเก็บไว้ใช้ตอนออฟไลน์ (บันทึกใบสั่งน้ำมัน) */
export async function creditCustomersForForecourt(tx: Tx) {
  const customers = await many<CustomerRow>(tx, 'SELECT * FROM customers WHERE active AND is_credit ORDER BY name');
  if (!customers.length) return [];
  const vehicles = await many<VehicleRow>(tx, 'SELECT * FROM customer_vehicles WHERE active AND customer_id = ANY($1::uuid[]) ORDER BY plate', [
    customers.map((c) => c.id),
  ]);
  const { today } = await tenantNow(tx);
  const balances = await customerBalances(
    tx,
    today,
    customers.map((c) => c.id),
  );
  return customers.map((c) => {
    const b = balanceDto(balanceOrEmpty(balances, c.id), c.credit_limit_satang);
    return {
      id: c.id,
      code: c.code,
      name: c.name,
      onHold: c.on_hold,
      creditLimitSatang: c.credit_limit_satang,
      availableSatang: b.availableSatang,
      vehicles: vehicles.filter((v) => v.customer_id === c.id).map((v) => ({ id: v.id, plate: v.plate, province: v.province })),
    };
  });
}

@Injectable()
export class CustomersService {
  constructor(@Inject(Db) private readonly db: Db) {}

  list(auth: AuthCtx, q: { q?: string; credit?: 'true' | 'false' }) {
    return this.db.withTenant(auth, async (tx) => {
      const rows = await many<CustomerRow>(
        tx,
        `SELECT * FROM customers
         WHERE ($1::text IS NULL OR name ILIKE '%' || $1 || '%' OR code ILIKE '%' || $1 || '%' OR tax_id LIKE $1 || '%'
                OR EXISTS (SELECT 1 FROM customer_vehicles v WHERE v.customer_id = customers.id AND v.plate ILIKE '%' || $1 || '%'))
           AND ($2::boolean IS NULL OR is_credit = $2)
           AND (active OR $3)
         ORDER BY active DESC, name LIMIT 500`,
        [q.q || null, q.credit === undefined ? null : q.credit === 'true', isManagerOrOwner(auth)],
      );
      const vehicles = rows.length
        ? await many<VehicleRow>(tx, 'SELECT * FROM customer_vehicles WHERE customer_id = ANY($1::uuid[]) ORDER BY plate', [rows.map((r) => r.id)])
        : [];
      return rows.map((c) => ({ ...customerDto(c), vehicles: vehicles.filter((v) => v.customer_id === c.id).map(vehicleDto) }));
    });
  }

  /** รายละเอียดลูกค้า: ยอดค้าง ใบสั่งที่ยังไม่วางบิล ใบแจ้งหนี้ และการรับชำระ */
  detail(auth: AuthCtx, id: string) {
    return this.db.withTenant(auth, async (tx) => {
      const c = await maybeOne<CustomerRow>(tx, 'SELECT * FROM customers WHERE id = $1', [id]);
      if (!c) throw notFound('ลูกค้า');
      const { today } = await tenantNow(tx);
      const balance = balanceOrEmpty(await customerBalances(tx, today, [id]), id);
      const vehicles = await many<VehicleRow>(tx, 'SELECT * FROM customer_vehicles WHERE customer_id = $1 ORDER BY active DESC, plate', [id]);
      const unbilled = await many<{
        id: string;
        root_id: string;
        branch_id: string;
        business_date: string;
        shift_no: number;
        plate: string | null;
        fuel_type_id: string;
        fuel_name: string;
        litres: string;
        price_satang: number;
        amount_satang: number;
        slip_no: string | null;
        over_limit: boolean;
        recorded_at: Date;
      }>(
        tx,
        `SELECT c.id, c.root_id, c.branch_id, s.business_date, s.shift_no, c.plate, c.fuel_type_id, f.name AS fuel_name,
                c.litres, c.price_satang, c.amount_satang, c.slip_no, c.over_limit, c.recorded_at
         FROM credit_sales_current c JOIN shifts s ON s.id = c.shift_id JOIN fuel_types f ON f.id = c.fuel_type_id
         WHERE c.customer_id = $1 AND NOT c.voided
           AND NOT EXISTS (SELECT 1 FROM tax_invoice_sources t WHERE t.credit_sale_root_id = c.root_id AND NOT t.released)
         ORDER BY s.business_date, s.shift_no, c.recorded_at`,
        [id],
      );
      const invoices = await many<{
        invoice_id: string;
        doc_no: string;
        kind: string;
        status: string;
        issue_date: string;
        due_date: string | null;
        total_satang: number;
        paid_satang: number;
      }>(
        tx,
        `SELECT b.invoice_id, i.doc_no, b.kind, b.status, b.issue_date, b.due_date, b.total_satang, b.paid_satang
         FROM invoice_balances b JOIN tax_invoices i ON i.id = b.invoice_id
         WHERE b.customer_id = $1 ORDER BY b.issue_date DESC, i.doc_no DESC LIMIT 100`,
        [id],
      );
      const payments = await many<{
        id: string;
        receipt_no: string;
        paid_on: string;
        amount_satang: number;
        method: string;
        reference: string | null;
        status: string;
      }>(tx, 'SELECT id, receipt_no, paid_on, amount_satang, method, reference, status FROM customer_payments WHERE customer_id = $1 ORDER BY paid_on DESC, receipt_no DESC LIMIT 100', [id]);
      return {
        customer: customerDto(c),
        balance: balanceDto(balance, c.credit_limit_satang),
        vehicles: vehicles.map(vehicleDto),
        unbilled: unbilled.map((u) => ({
          id: u.id,
          rootId: u.root_id,
          branchId: u.branch_id,
          businessDate: u.business_date,
          shiftNo: u.shift_no,
          plate: u.plate,
          fuelTypeId: u.fuel_type_id,
          fuelName: u.fuel_name,
          litres: u.litres,
          priceSatang: u.price_satang,
          amountSatang: u.amount_satang,
          slipNo: u.slip_no,
          overLimit: u.over_limit,
          recordedAt: u.recorded_at,
        })),
        invoices: invoices.map((i) => ({
          id: i.invoice_id,
          docNo: i.doc_no,
          kind: i.kind,
          status: i.status,
          issueDate: i.issue_date,
          dueDate: i.due_date,
          totalSatang: i.total_satang,
          paidSatang: i.paid_satang,
          outstandingSatang: i.status === 'issued' ? i.total_satang - i.paid_satang : 0,
          overdue: i.status === 'issued' && i.due_date !== null && i.due_date < today && i.total_satang > i.paid_satang,
        })),
        payments: payments.map((p) => ({
          id: p.id,
          receiptNo: p.receipt_no,
          paidOn: p.paid_on,
          amountSatang: p.amount_satang,
          method: p.method,
          reference: p.reference,
          status: p.status,
        })),
      };
    });
  }

  create(auth: AuthCtx, input: CustomerInput) {
    // พนักงานเพิ่มลูกค้าได้เพื่อออกใบกำกับภาษีเต็มรูป แต่ให้เครดิตไม่ได้
    if (!isManagerOrOwner(auth) && (input.isCredit || input.creditLimitSatang != null)) {
      throw forbidden('เฉพาะผู้จัดการหรือเจ้าของที่เปิดเครดิตให้ลูกค้าได้');
    }
    return this.db.withTenant(auth, async (tx) => {
      const row = await one<CustomerRow>(
        tx,
        `INSERT INTO customers (tenant_id, code, name, tax_id, tax_branch_no, address, phone, contact_name, email,
           is_credit, credit_limit_satang, credit_days, on_hold, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10, false), $11, coalesce($12, 30), coalesce($13, false), $14)
         RETURNING *`,
        [
          auth.tenantId,
          input.code,
          input.name,
          input.taxId ?? null,
          input.taxBranchNo ?? null,
          input.address ?? null,
          input.phone ?? null,
          input.contactName ?? null,
          input.email ?? null,
          input.isCredit ?? null,
          input.creditLimitSatang ?? null,
          input.creditDays ?? null,
          input.onHold ?? null,
          input.note ?? null,
        ],
      );
      return { ...customerDto(row), vehicles: [] };
    });
  }

  update(auth: AuthCtx, id: string, input: Partial<CustomerInput> & { active?: boolean }) {
    return this.db.withTenant(auth, async (tx) => {
      const cur = await maybeOne<CustomerRow>(tx, 'SELECT * FROM customers WHERE id = $1', [id]);
      if (!cur) throw notFound('ลูกค้า');
      const set: string[] = [];
      const vals: unknown[] = [id];
      const map: Record<string, string> = {
        code: 'code',
        name: 'name',
        taxId: 'tax_id',
        taxBranchNo: 'tax_branch_no',
        address: 'address',
        phone: 'phone',
        contactName: 'contact_name',
        email: 'email',
        isCredit: 'is_credit',
        creditLimitSatang: 'credit_limit_satang',
        creditDays: 'credit_days',
        onHold: 'on_hold',
        note: 'note',
        active: 'active',
      };
      for (const [k, col] of Object.entries(map)) {
        if (k in input) {
          vals.push((input as Record<string, unknown>)[k] ?? null);
          set.push(`${col} = $${vals.length}`);
        }
      }
      if (!set.length) return customerDto(cur);
      const row = await one<CustomerRow>(tx, `UPDATE customers SET ${set.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`, vals);
      return customerDto(row);
    });
  }

  addVehicle(auth: AuthCtx, customerId: string, input: z.infer<typeof VehicleBody>) {
    return this.db.withTenant(auth, async (tx) => {
      if (!(await maybeOne(tx, 'SELECT 1 FROM customers WHERE id = $1', [customerId]))) throw notFound('ลูกค้า');
      const row = await one<VehicleRow>(
        tx,
        `INSERT INTO customer_vehicles (tenant_id, customer_id, plate, province, note) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [auth.tenantId, customerId, input.plate.replace(/\s+/g, ' '), input.province ?? null, input.note ?? null],
      );
      return vehicleDto(row);
    });
  }

  updateVehicle(auth: AuthCtx, vehicleId: string, input: Partial<z.infer<typeof VehicleBody>> & { active?: boolean }) {
    return this.db.withTenant(auth, async (tx) => {
      const row = await maybeOne<VehicleRow>(
        tx,
        `UPDATE customer_vehicles SET plate = coalesce($2, plate), province = coalesce($3, province), note = coalesce($4, note),
           active = coalesce($5, active) WHERE id = $1 RETURNING *`,
        [vehicleId, input.plate ?? null, input.province ?? null, input.note ?? null, input.active ?? null],
      );
      if (!row) throw notFound('รถ');
      return vehicleDto(row);
    });
  }

  /** ลูกหนี้ทั้งหมด: ยอดค้าง อายุหนี้ วงเงินคงเหลือ — เรียงคนที่เกินกำหนดมากสุดก่อน */
  receivables(auth: AuthCtx) {
    return this.db.withTenant(auth, async (tx) => {
      const { today } = await tenantNow(tx);
      const customers = await many<CustomerRow>(tx, 'SELECT * FROM customers WHERE is_credit OR id IN (SELECT customer_id FROM tax_invoices WHERE kind = $1)', [
        'credit_invoice',
      ]);
      const balances = await customerBalances(tx, today);
      const rows = customers.map((c) => ({ customer: customerDto(c), balance: balanceDto(balanceOrEmpty(balances, c.id), c.credit_limit_satang) }));
      rows.sort((a, b) => b.balance.overdueSatang - a.balance.overdueSatang || b.balance.totalOwedSatang - a.balance.totalOwedSatang);
      const totals = rows.reduce(
        (t, r) => ({
          unbilledSatang: t.unbilledSatang + r.balance.unbilledSatang,
          billedOutstandingSatang: t.billedOutstandingSatang + r.balance.billedOutstandingSatang,
          overdueSatang: t.overdueSatang + r.balance.overdueSatang,
        }),
        { unbilledSatang: 0, billedOutstandingSatang: 0, overdueSatang: 0 },
      );
      return { asOf: today, totals, customers: rows };
    });
  }
}

@Controller()
export class CustomersController {
  constructor(@Inject(CustomersService) private readonly customers: CustomersService) {}

  @Get('customers')
  list(@CurrentAuth() auth: AuthCtx, @Query() query: unknown) {
    return this.customers.list(auth, parse(ListQuery, query));
  }

  @Post('customers')
  create(@CurrentAuth() auth: AuthCtx, @Body() body: unknown) {
    return this.customers.create(auth, parse(CustomerBody, body));
  }

  @Get('customers/:id')
  @Roles('owner', 'manager')
  detail(@CurrentAuth() auth: AuthCtx, @Param('id') id: string) {
    return this.customers.detail(auth, parse(uuid, id));
  }

  @Patch('customers/:id')
  @Roles('owner', 'manager')
  update(@CurrentAuth() auth: AuthCtx, @Param('id') id: string, @Body() body: unknown) {
    return this.customers.update(auth, parse(uuid, id), parse(CustomerPatch, body));
  }

  @Post('customers/:id/vehicles')
  @Roles('owner', 'manager')
  addVehicle(@CurrentAuth() auth: AuthCtx, @Param('id') id: string, @Body() body: unknown) {
    return this.customers.addVehicle(auth, parse(uuid, id), parse(VehicleBody, body));
  }

  @Patch('vehicles/:id')
  @Roles('owner', 'manager')
  updateVehicle(@CurrentAuth() auth: AuthCtx, @Param('id') id: string, @Body() body: unknown) {
    return this.customers.updateVehicle(auth, parse(uuid, id), parse(VehiclePatch, body));
  }

  @Get('receivables')
  @Roles('owner', 'manager')
  receivables(@CurrentAuth() auth: AuthCtx) {
    return this.customers.receivables(auth);
  }
}
