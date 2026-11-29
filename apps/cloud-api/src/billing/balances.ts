import { many, Tx } from '../db/db.js';

export interface CustomerBalance {
  customerId: string;
  /** ใบสั่งน้ำมันที่ยังไม่วางบิล */
  unbilledSatang: number;
  unbilledCount: number;
  /** ใบแจ้งหนี้ที่ยังค้างชำระ (รวมยังไม่ถึงกำหนด) */
  billedOutstandingSatang: number;
  overdueSatang: number;
  overdue1to30: number;
  overdue31to60: number;
  overdue61plus: number;
  oldestDueDate: string | null;
  /** ยอดค้างทั้งหมด = ยังไม่วางบิล + ค้างชำระ */
  totalOwedSatang: number;
}

const empty = (customerId: string): CustomerBalance => ({
  customerId,
  unbilledSatang: 0,
  unbilledCount: 0,
  billedOutstandingSatang: 0,
  overdueSatang: 0,
  overdue1to30: 0,
  overdue31to60: 0,
  overdue61plus: 0,
  oldestDueDate: null,
  totalOwedSatang: 0,
});

/** ยอดลูกหนี้ของลูกค้า (null = ทุกราย) ณ วันที่ today */
export async function customerBalances(tx: Tx, today: string, customerIds: string[] | null = null): Promise<Map<string, CustomerBalance>> {
  const filter = customerIds ? 'AND customer_id = ANY($2::uuid[])' : '';
  const params: unknown[] = customerIds ? [today, customerIds] : [today];
  const unbilled = await many<{ customer_id: string; amount: number; n: number }>(
    tx,
    `SELECT customer_id, sum(amount_satang)::bigint AS amount, count(*)::int AS n
     FROM credit_sales_current c
     WHERE NOT voided AND $1::date IS NOT NULL ${filter}
       AND NOT EXISTS (SELECT 1 FROM tax_invoice_sources s WHERE s.credit_sale_root_id = c.root_id AND NOT s.released)
     GROUP BY customer_id`,
    params,
  );
  const billed = await many<{
    customer_id: string;
    outstanding: number;
    overdue: number;
    b30: number;
    b60: number;
    b61: number;
    oldest_due: string | null;
  }>(
    tx,
    `SELECT customer_id,
       sum(total_satang - paid_satang)::bigint AS outstanding,
       sum(CASE WHEN due_date < $1::date THEN total_satang - paid_satang ELSE 0 END)::bigint AS overdue,
       sum(CASE WHEN due_date < $1::date AND $1::date - due_date <= 30 THEN total_satang - paid_satang ELSE 0 END)::bigint AS b30,
       sum(CASE WHEN $1::date - due_date BETWEEN 31 AND 60 THEN total_satang - paid_satang ELSE 0 END)::bigint AS b60,
       sum(CASE WHEN $1::date - due_date > 60 THEN total_satang - paid_satang ELSE 0 END)::bigint AS b61,
       min(due_date) FILTER (WHERE due_date < $1::date) AS oldest_due
     FROM invoice_balances
     WHERE kind = 'credit_invoice' AND status = 'issued' AND total_satang > paid_satang ${filter}
     GROUP BY customer_id`,
    params,
  );
  const out = new Map<string, CustomerBalance>();
  const get = (id: string) => {
    let b = out.get(id);
    if (!b) out.set(id, (b = empty(id)));
    return b;
  };
  for (const u of unbilled) {
    const b = get(u.customer_id);
    b.unbilledSatang = u.amount;
    b.unbilledCount = u.n;
  }
  for (const r of billed) {
    const b = get(r.customer_id);
    b.billedOutstandingSatang = r.outstanding;
    b.overdueSatang = r.overdue;
    b.overdue1to30 = r.b30;
    b.overdue31to60 = r.b60;
    b.overdue61plus = r.b61;
    b.oldestDueDate = r.oldest_due;
  }
  for (const b of out.values()) b.totalOwedSatang = b.unbilledSatang + b.billedOutstandingSatang;
  for (const id of customerIds ?? []) get(id);
  return out;
}

export function balanceOrEmpty(map: Map<string, CustomerBalance>, id: string): CustomerBalance {
  return map.get(id) ?? empty(id);
}
