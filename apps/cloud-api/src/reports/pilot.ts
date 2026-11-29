import { Body, Controller, Get, Inject, Injectable, Param, Put, Query } from '@nestjs/common';
import { z } from 'zod';

import { AuthCtx, CurrentAuth, Roles } from '../auth/auth-context.js';
import { assertBranch, tenantNow } from '../common/access.js';
import { badRequest } from '../common/errors.js';
import { dbLitres } from '../common/units.js';
import { isoDate, litres, parse, satang, text, uuid } from '../common/validation.js';
import { Db, many, maybeOne, Tx } from '../db/db.js';
import { thaiDate } from '../notify/outbox.js';
import { reconcile } from '../stock/reconciliation.js';
import { tankDips, tankFlows } from '../stock/tank-status.js';
import { BaselineInput, closingStreak, compare, daysBetween, median, pct, summaryText, SystemFigures } from './pilot-calc.js';

interface BaselineRow {
  period_from: string;
  period_to: string;
  source: string | null;
  shift_count: number;
  cash_short_satang: number;
  cash_over_satang: number;
  shifts_with_diff: number | null;
  fuel_sold_litres: string | null;
  fuel_variance_litres: string | null;
  tank_count: number | null;
  close_minutes: string | null;
  report_delay_hours: string | null;
  note: string | null;
  updated_at: Date;
}

const baselineDto = (b: BaselineRow) => ({
  periodFrom: b.period_from,
  periodTo: b.period_to,
  source: b.source,
  shiftCount: b.shift_count,
  cashShortSatang: b.cash_short_satang,
  cashOverSatang: b.cash_over_satang,
  shiftsWithDiff: b.shifts_with_diff,
  fuelSoldLitres: b.fuel_sold_litres,
  fuelVarianceLitres: b.fuel_variance_litres,
  tankCount: b.tank_count,
  closeMinutes: b.close_minutes === null ? null : Number(b.close_minutes),
  reportDelayHours: b.report_delay_hours === null ? null : Number(b.report_delay_hours),
  note: b.note,
  updatedAt: b.updated_at,
});

const toInput = (b: BaselineRow): BaselineInput => ({
  periodFrom: b.period_from,
  periodTo: b.period_to,
  shiftCount: b.shift_count,
  cashShortSatang: b.cash_short_satang,
  cashOverSatang: b.cash_over_satang,
  shiftsWithDiff: b.shifts_with_diff,
  fuelSoldMilli: dbLitres(b.fuel_sold_litres),
  fuelVarianceMilli: dbLitres(b.fuel_variance_litres),
  tankCount: b.tank_count,
  closeMinutes: b.close_minutes === null ? null : Number(b.close_minutes),
  reportDelayHours: b.report_delay_hours === null ? null : Number(b.report_delay_hours),
});

/** ลิตรมีเครื่องหมาย (ขาด = ติดลบ) */
const signedLitres = z.string().regex(/^-?\d{1,11}(\.\d{1,3})?$/, 'ลิตรต้องเป็นตัวเลขทศนิยมไม่เกิน 3 ตำแหน่ง');
const decimal1 = z.number().min(0).max(99_999);

const BaselineBody = z
  .object({
    periodFrom: isoDate,
    periodTo: isoDate,
    source: text(200).nullish(),
    shiftCount: z.number().int().min(1, 'จำนวนกะต้องมากกว่า 0').max(10_000),
    cashShortSatang: satang,
    cashOverSatang: satang,
    shiftsWithDiff: z.number().int().min(0).nullish(),
    fuelSoldLitres: litres.nullish(),
    fuelVarianceLitres: signedLitres.nullish(),
    tankCount: z.number().int().min(1).max(100).nullish(),
    closeMinutes: decimal1.nullish(),
    reportDelayHours: decimal1.nullish(),
    note: text(1000).nullish(),
  })
  .refine((b) => b.periodFrom <= b.periodTo, { message: 'วันเริ่มต้องไม่เกินวันสิ้นสุด' })
  .refine((b) => b.shiftsWithDiff == null || b.shiftsWithDiff <= b.shiftCount, { message: 'กะที่เงินไม่ตรงต้องไม่เกินจำนวนกะ' });

type BaselineBodyT = z.infer<typeof BaselineBody>;

const ReportQuery = z
  .object({ from: isoDate, to: isoDate })
  .refine((r) => r.from <= r.to, { message: 'วันเริ่มต้องไม่เกินวันสิ้นสุด' })
  .refine((r) => daysBetween(r.from, r.to) <= 366, { message: 'ช่วงรายงานต้องไม่เกิน 1 ปี' });

/**
 * ผลการใช้ระบบของปั๊มนำร่อง — เทียบตัวเลขก่อนใช้ (สมุด) กับหลังใช้ (ระบบ) และนับด่าน 2
 */
@Injectable()
export class PilotService {
  constructor(@Inject(Db) private readonly db: Db) {}

  getBaseline(auth: AuthCtx, branchId: string) {
    return this.db.withTenant(auth, async (tx) => {
      await assertBranch(tx, auth, branchId);
      const row = await maybeOne<BaselineRow>(tx, 'SELECT * FROM pilot_baselines WHERE branch_id = $1', [branchId]);
      return row ? baselineDto(row) : null;
    });
  }

  putBaseline(auth: AuthCtx, branchId: string, b: BaselineBodyT) {
    return this.db.withTenant(auth, async (tx) => {
      await assertBranch(tx, auth, branchId);
      const row = await maybeOne<BaselineRow>(
        tx,
        `INSERT INTO pilot_baselines (tenant_id, branch_id, period_from, period_to, source, shift_count, cash_short_satang,
           cash_over_satang, shifts_with_diff, fuel_sold_litres, fuel_variance_litres, tank_count, close_minutes,
           report_delay_hours, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (branch_id) DO UPDATE SET
           period_from = EXCLUDED.period_from, period_to = EXCLUDED.period_to, source = EXCLUDED.source,
           shift_count = EXCLUDED.shift_count, cash_short_satang = EXCLUDED.cash_short_satang,
           cash_over_satang = EXCLUDED.cash_over_satang, shifts_with_diff = EXCLUDED.shifts_with_diff,
           fuel_sold_litres = EXCLUDED.fuel_sold_litres, fuel_variance_litres = EXCLUDED.fuel_variance_litres,
           tank_count = EXCLUDED.tank_count, close_minutes = EXCLUDED.close_minutes,
           report_delay_hours = EXCLUDED.report_delay_hours, note = EXCLUDED.note, updated_at = now()
         RETURNING *`,
        [
          auth.tenantId,
          branchId,
          b.periodFrom,
          b.periodTo,
          b.source ?? null,
          b.shiftCount,
          b.cashShortSatang,
          b.cashOverSatang,
          b.shiftsWithDiff ?? null,
          b.fuelSoldLitres ?? null,
          b.fuelVarianceLitres ?? null,
          b.tankCount ?? null,
          b.closeMinutes ?? null,
          b.reportDelayHours ?? null,
          b.note ?? null,
          auth.userId,
        ],
      );
      return baselineDto(row!);
    });
  }

  report(auth: AuthCtx, branchId: string, from: string, to: string) {
    return this.db.withTenant(auth, async (tx) => {
      const branch = await assertBranch(tx, auth, branchId);
      const { today } = await tenantNow(tx);
      if (from > today) throw badRequest('FUTURE_RANGE', 'ช่วงรายงานยังไม่ถึง');
      const asOf = to < today ? to : today;
      const sys = await this.systemFigures(tx, branchId, from, asOf);
      const baselineRow = await maybeOne<BaselineRow>(tx, 'SELECT * FROM pilot_baselines WHERE branch_id = $1', [branchId]);
      const comparisons = compare(baselineRow ? toInput(baselineRow) : null, sys.figures);

      const byDate = await this.shiftsByDate(tx, branchId, asOf);
      const streak = closingStreak(byDate, asOf, today);
      const tenant = await maybeOne<{ name: string }>(tx, 'SELECT name FROM tenants');
      const title = `ผลการใช้ระบบ — ${tenant?.name ?? ''} ${branch.name} (${thaiDate(from)}–${thaiDate(asOf)}, ${sys.figures.shiftCount} กะ)`;

      return {
        branch: { id: branch.id, name: branch.name },
        range: { from, to: asOf, days: daysBetween(from, asOf), daysWithShifts: sys.figures.days },
        baseline: baselineRow ? baselineDto(baselineRow) : null,
        system: sys.detail,
        comparisons,
        gate2: { streakDays: streak.days, targetDays: 30, passed: streak.days >= 30, brokenAt: streak.brokenAt, reason: streak.reason },
        summaryText: summaryText(title, comparisons, streak.days),
      };
    });
  }

  private async systemFigures(tx: Tx, branchId: string, from: string, to: string) {
    const shifts = await many<{
      id: string;
      business_date: string;
      status: string;
      first_submit: Date | null;
      first_approve: Date | null;
      first_close: Date | null;
      expected: number;
      collected: number;
    }>(
      tx,
      `SELECT s.id, s.business_date, s.status,
         (SELECT min(e.at) FROM shift_events e WHERE e.shift_id = s.id AND e.action = 'submit') AS first_submit,
         (SELECT min(e.at) FROM shift_events e WHERE e.shift_id = s.id AND e.action = 'approve') AS first_approve,
         (SELECT min(coalesce(m.device_at, m.recorded_at)) FROM meter_readings m WHERE m.shift_id = s.id AND m.kind = 'close') AS first_close,
         (SELECT coalesce(sum(round((l.meter_litres - l.test_litres) * l.price_satang)), 0)::bigint
            FROM shift_lines l WHERE l.shift_id = s.id AND l.meter_litres IS NOT NULL) AS expected,
         (SELECT coalesce(sum(c.amount_satang), 0)::bigint FROM shift_collections_current c WHERE c.shift_id = s.id) AS collected
       FROM shifts s
       WHERE s.branch_id = $1 AND s.business_date BETWEEN $2 AND $3 AND s.status IN ('submitted', 'approved')`,
      [branchId, from, to],
    );
    const diffs = shifts.map((s) => s.collected - s.expected);
    const shortSatang = diffs.filter((d) => d < 0).reduce((a, d) => a - d, 0);
    const overSatang = diffs.filter((d) => d > 0).reduce((a, d) => a + d, 0);
    const avgAbsDiffSatang = diffs.length ? Math.round(diffs.reduce((a, d) => a + Math.abs(d), 0) / diffs.length) : 0;

    // เวลาปิดกะ: จากจดมิเตอร์ปลายกะหัวแรก ถึงส่งปิดกะครั้งแรก (ตัดค่าผิดปกติ > 24 ชม.)
    const closeMinutes = shifts
      .filter((s) => s.first_close && s.first_submit)
      .map((s) => (s.first_submit!.getTime() - s.first_close!.getTime()) / 60_000)
      .filter((m) => m >= 0 && m <= 24 * 60);
    const approveHours = shifts
      .filter((s) => s.first_submit && s.first_approve)
      .map((s) => (s.first_approve!.getTime() - s.first_submit!.getTime()) / 3_600_000)
      .filter((h) => h >= 0);

    const ids = shifts.map((s) => s.id);
    const quality = await maybeOne<{ corrections: number; readings: number; with_photo: number }>(
      tx,
      `SELECT
         (SELECT count(*) FROM meter_readings WHERE shift_id = ANY($1::uuid[]) AND supersedes_id IS NOT NULL)
         + (SELECT count(*) FROM shift_collections WHERE shift_id = ANY($1::uuid[]) AND supersedes_id IS NOT NULL)
         + (SELECT count(*) FROM pump_tests WHERE shift_id = ANY($1::uuid[]) AND supersedes_id IS NOT NULL) AS corrections,
         (SELECT count(*) FROM meter_readings_current WHERE shift_id = ANY($1::uuid[]))::int AS readings,
         (SELECT count(*) FROM meter_readings_current WHERE shift_id = ANY($1::uuid[]) AND photo_id IS NOT NULL)::int AS with_photo`,
      [ids],
    );

    // น้ำมัน: เทียบยอดรายวันของทุกถังในช่วง
    const tanks = await many<{ id: string; code: string; name: string }>(
      tx,
      'SELECT id, code, name FROM tanks WHERE branch_id = $1 AND active ORDER BY sort_order, code',
      [branchId],
    );
    const start = new Date(Date.parse(from) - 31 * 86_400_000).toISOString().slice(0, 10);
    const dips = await tankDips(tx, tanks.map((t) => t.id), start);
    const flows = await tankFlows(tx, tanks.map((t) => t.id), start);
    const perTank = tanks.map((t) => {
      const rows = reconcile(dips.get(t.id) ?? [], flows.get(t.id) ?? new Map(), from, to);
      const variance = rows.reduce((a, r) => a + r.varianceMilli, 0);
      const sold = rows.reduce((a, r) => a + r.salesMilli, 0);
      return { tankId: t.id, code: t.code, name: t.name, days: rows.length, varianceMilli: variance, soldMilli: sold };
    });
    const tankDays = perTank.reduce((a, t) => a + t.days, 0);

    // ปรับเป็น "ต่อเดือน" ด้วยจำนวนวันที่มีกะปิดแล้วจริง ไม่ใช่ความยาวช่วงที่เลือก (ช่วงอาจยาวกว่าวันที่เริ่มใช้ระบบ)
    const days = new Set(shifts.map((s) => s.business_date)).size;
    const figures: SystemFigures = {
      days,
      shiftCount: shifts.length,
      avgAbsDiffSatang,
      shortSatang,
      overSatang,
      shiftsWithDiff: diffs.filter((d) => d !== 0).length,
      fuelSoldMilli: perTank.reduce((a, t) => a + t.soldMilli, 0),
      tankAbsVarianceMilli: perTank.reduce((a, t) => a + Math.abs(t.varianceMilli), 0),
      fuelNetVarianceMilli: perTank.reduce((a, t) => a + t.varianceMilli, 0),
      tankDays,
      closeMedianMinutes: closeMinutes.length ? Math.round(median(closeMinutes)! * 10) / 10 : null,
    };
    const l = (milli: number) => (milli / 1000).toFixed(3);
    return {
      figures,
      detail: {
        shiftCount: shifts.length,
        pendingApproval: shifts.filter((s) => s.status === 'submitted').length,
        cash: {
          avgAbsDiffSatang,
          shortSatang,
          overSatang,
          shiftsWithDiff: figures.shiftsWithDiff,
          exactPercent: pct(shifts.length - figures.shiftsWithDiff, shifts.length),
        },
        fuel: {
          soldLitres: l(figures.fuelSoldMilli),
          netVarianceLitres: l(figures.fuelNetVarianceMilli),
          variancePercent: pct(figures.fuelNetVarianceMilli, figures.fuelSoldMilli),
          perTank: perTank.map((t) => ({
            tankId: t.tankId,
            name: t.name,
            days: t.days,
            soldLitres: l(t.soldMilli),
            varianceLitres: l(t.varianceMilli),
            variancePercent: pct(t.varianceMilli, t.soldMilli),
          })),
        },
        closing: { medianMinutes: figures.closeMedianMinutes, samples: closeMinutes.length },
        approval: {
          medianHours: approveHours.length ? Math.round(median(approveHours)! * 10) / 10 : null,
          samples: approveHours.length,
        },
        quality: {
          corrections: Number(quality?.corrections ?? 0),
          correctionsPerShift: shifts.length ? Math.round((Number(quality?.corrections ?? 0) / shifts.length) * 100) / 100 : 0,
          photoCoveragePercent: pct(quality?.with_photo ?? 0, quality?.readings ?? 0),
        },
      },
    };
  }

  private async shiftsByDate(tx: Tx, branchId: string, asOf: string) {
    const rows = await many<{ business_date: string; total: number; closed: number }>(
      tx,
      `SELECT business_date, count(*)::int AS total, count(*) FILTER (WHERE status <> 'open')::int AS closed
       FROM shifts WHERE branch_id = $1 AND business_date BETWEEN ($2::date - 1000) AND $2::date
       GROUP BY business_date`,
      [branchId, asOf],
    );
    return new Map(rows.map((r) => [r.business_date, { total: r.total, closed: r.closed }]));
  }
}

@Controller()
export class PilotController {
  constructor(@Inject(PilotService) private readonly pilot: PilotService) {}

  @Get('branches/:id/pilot-baseline')
  @Roles('owner', 'manager')
  getBaseline(@CurrentAuth() auth: AuthCtx, @Param('id') id: string) {
    return this.pilot.getBaseline(auth, parse(uuid, id));
  }

  @Put('branches/:id/pilot-baseline')
  @Roles('owner', 'manager')
  putBaseline(@CurrentAuth() auth: AuthCtx, @Param('id') id: string, @Body() body: unknown) {
    return this.pilot.putBaseline(auth, parse(uuid, id), parse(BaselineBody, body));
  }

  @Get('branches/:id/pilot-report')
  @Roles('owner', 'manager')
  report(@CurrentAuth() auth: AuthCtx, @Param('id') id: string, @Query() query: unknown) {
    const q = parse(ReportQuery, query);
    return this.pilot.report(auth, parse(uuid, id), q.from, q.to);
  }
}

