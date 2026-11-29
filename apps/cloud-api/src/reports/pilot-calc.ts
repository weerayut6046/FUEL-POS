/**
 * ตัวชี้วัด "ก่อน/หลังใช้ระบบ" ของปั๊มนำร่อง (ฟังก์ชันล้วน)
 *
 * ทำให้ตัวเลขจากสมุด (ก่อน) และจากระบบ (หลัง) เทียบกันได้ โดยปรับเป็นหน่วยเดียวกัน:
 * ต่อกะ · ต่อถังต่อ 30 วัน · เปอร์เซ็นต์ของยอดขาย · นาที/ชั่วโมง
 */

import { divRoundHalfUp, formatBaht, formatLitresShort } from '../common/units.js';

export interface BaselineInput {
  periodFrom: string;
  periodTo: string;
  shiftCount: number;
  cashShortSatang: number;
  cashOverSatang: number;
  shiftsWithDiff: number | null;
  fuelSoldMilli: number | null;
  fuelVarianceMilli: number | null;
  tankCount: number | null;
  closeMinutes: number | null;
  reportDelayHours: number | null;
}

export interface SystemFigures {
  days: number;
  shiftCount: number;
  avgAbsDiffSatang: number;
  shortSatang: number;
  overSatang: number;
  shiftsWithDiff: number;
  fuelSoldMilli: number;
  /** ผลรวมขาด/เกินสุทธิของแต่ละถัง (ใช้ค่าสัมบูรณ์ต่อถังเพื่อไม่ให้ถังขาดกับถังเกินหักล้างกัน) */
  tankAbsVarianceMilli: number;
  fuelNetVarianceMilli: number;
  tankDays: number;
  closeMedianMinutes: number | null;
}

export interface Comparison {
  key: string;
  label: string;
  unit: string;
  before: number | null;
  after: number | null;
  /** เปลี่ยนไปกี่เปอร์เซ็นต์ (ติดลบ = ลดลง) */
  changePercent: number | null;
  /** ดีขึ้นหรือไม่ (null = เทียบไม่ได้) */
  better: boolean | null;
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

function change(before: number | null, after: number | null, lowerIsBetter: boolean): Pick<Comparison, 'changePercent' | 'better'> {
  if (before === null || after === null) return { changePercent: null, better: null };
  const changePercent = before === 0 ? (after === 0 ? 0 : null) : round1(((after - before) / Math.abs(before)) * 100);
  const better = after === before ? null : lowerIsBetter ? after < before : after > before;
  return { changePercent, better };
}

export function compare(baseline: BaselineInput | null, sys: SystemFigures): Comparison[] {
  const bDays = baseline ? daysBetween(baseline.periodFrom, baseline.periodTo) : null;
  const rows: Comparison[] = [];
  const push = (key: string, label: string, unit: string, before: number | null, after: number | null, lowerIsBetter = true) =>
    rows.push({ key, label, unit, before, after, ...change(before, after, lowerIsBetter) });

  // เงิน
  push(
    'cash_abs_per_shift',
    'เงินขาด/เกินเฉลี่ยต่อกะ',
    'บาท',
    baseline ? round2((baseline.cashShortSatang + baseline.cashOverSatang) / baseline.shiftCount / 100) : null,
    sys.shiftCount ? round2(sys.avgAbsDiffSatang / 100) : null,
  );
  push(
    'cash_short_per_30d',
    'เงินขาดรวมต่อเดือน',
    'บาท',
    baseline && bDays ? round2((baseline.cashShortSatang * 30) / bDays / 100) : null,
    sys.days ? round2((sys.shortSatang * 30) / sys.days / 100) : null,
  );
  push(
    'cash_exact_percent',
    'กะที่เงินตรงพอดี',
    '%',
    baseline?.shiftsWithDiff != null ? round1(((baseline.shiftCount - baseline.shiftsWithDiff) / baseline.shiftCount) * 100) : null,
    sys.shiftCount ? round1(((sys.shiftCount - sys.shiftsWithDiff) / sys.shiftCount) * 100) : null,
    false,
  );

  // น้ำมัน
  push(
    'fuel_per_tank_30d',
    'น้ำมันขาด/เกินต่อถังต่อเดือน',
    'ลิตร',
    baseline?.fuelVarianceMilli != null && baseline.tankCount && bDays
      ? round2((Math.abs(baseline.fuelVarianceMilli) / baseline.tankCount / 1000) * (30 / bDays))
      : null,
    sys.tankDays ? round2((sys.tankAbsVarianceMilli / 1000) * (30 / sys.tankDays)) : null,
  );
  push(
    'fuel_percent_of_sales',
    'น้ำมันขาด/เกินเทียบยอดขาย',
    '%',
    baseline?.fuelVarianceMilli != null && baseline.fuelSoldMilli ? round2((Math.abs(baseline.fuelVarianceMilli) / baseline.fuelSoldMilli) * 100) : null,
    sys.fuelSoldMilli ? round2((Math.abs(sys.fuelNetVarianceMilli) / sys.fuelSoldMilli) * 100) : null,
  );

  // เวลา
  push('close_minutes', 'เวลาที่ใช้ปิดกะ', 'นาที', baseline?.closeMinutes ?? null, sys.closeMedianMinutes);
  push(
    'report_delay_hours',
    'เจ้าของเห็นตัวเลขหลังปิดกะ',
    'ชั่วโมง',
    baseline?.reportDelayHours ?? null,
    sys.closeMedianMinutes === null ? null : round1(sys.closeMedianMinutes / 60),
  );
  return rows;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * ด่าน 2 ของแผน: ปั๊มปิดกะด้วยระบบต่อเนื่องกี่วัน
 * วันที่นับ = มีกะอย่างน้อย 1 กะ และทุกกะส่งปิดแล้ว · วันล่าสุดที่ยังทำงานอยู่ (วันนี้) ไม่ตัดสาย
 */
export function closingStreak(
  byDate: Map<string, { total: number; closed: number }>,
  asOf: string,
  today: string,
): { days: number; brokenAt: string | null; reason: string | null } {
  let d = asOf;
  let days = 0;
  for (let i = 0; i < 1000; i++) {
    const s = byDate.get(d);
    const inProgress = d === today;
    if (!s || s.total === 0) {
      if (!inProgress) return { days, brokenAt: d, reason: 'ไม่มีการปิดกะในระบบ' };
    } else if (s.closed < s.total) {
      if (!inProgress) return { days, brokenAt: d, reason: `ยังไม่ได้ส่งปิดกะ ${s.total - s.closed} กะ` };
    } else {
      days++;
    }
    d = new Date(Date.parse(d) - 86_400_000).toISOString().slice(0, 10);
  }
  return { days, brokenAt: null, reason: null };
}

const fmt = (c: Comparison, v: number | null) => {
  if (v === null) return '-';
  if (c.unit === 'บาท') return `${formatBaht(Math.round(v * 100))} บาท`;
  if (c.unit === 'ลิตร') return `${formatLitresShort(Math.round(v * 1000))} ลิตร`;
  return c.unit === '%' ? `${v}%` : `${v} ${c.unit}`;
};

/** ข้อความสรุปสำหรับคัดลอกไปใช้ในกรณีศึกษา/ส่ง LINE */
export function summaryText(title: string, comparisons: Comparison[], streakDays: number): string {
  const lines = [title];
  for (const c of comparisons) {
    if (c.before === null && c.after === null) continue;
    let delta = '';
    if (c.changePercent !== null && c.changePercent !== 0 && c.before !== null) {
      delta = ` (${c.changePercent < 0 ? 'ลดลง' : 'เพิ่มขึ้น'} ${Math.abs(c.changePercent)}%)`;
    }
    lines.push(`• ${c.label}: ${c.before === null ? '' : `${fmt(c, c.before)} → `}${fmt(c, c.after)}${delta}`);
  }
  lines.push(`• ปิดกะด้วยระบบต่อเนื่อง ${streakDays} วัน${streakDays >= 30 ? ' ✅ ผ่านด่าน 2' : ` (เป้าหมาย 30 วัน)`}`);
  return lines.join('\n');
}

/** เปอร์เซ็นต์ 2 ตำแหน่งจากจำนวนเต็ม */
export function pct(part: number, whole: number): number | null {
  if (!whole) return null;
  return divRoundHalfUp(part * 10000, whole) / 100;
}
