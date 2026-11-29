/**
 * ตัวช่วยสำหรับเอกสารภาษี (ฟังก์ชันล้วน)
 */

import { divRoundHalfUp } from '../common/units.js';

/**
 * แยกภาษีจากราคาที่รวม VAT แล้ว (ราคาน้ำมันหน้าปั๊มรวม VAT)
 *   VAT = ยอดรวม × อัตรา / (100 + อัตรา) ปัดเป็นสตางค์ครึ่งขึ้น · มูลค่าสินค้า = ยอดรวม − VAT
 */
export function splitVat(totalSatang: number, rateBp: number, vatRegistered: boolean): { subtotalSatang: number; vatSatang: number } {
  if (!vatRegistered || rateBp === 0) return { subtotalSatang: totalSatang, vatSatang: 0 };
  const vatSatang = divRoundHalfUp(totalSatang * rateBp, 10_000 + rateBp);
  return { subtotalSatang: totalSatang - vatSatang, vatSatang };
}

const DIGITS = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
const PLACES = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];

/** อ่านจำนวนเต็มบวกเป็นภาษาไทย (ไม่รวมคำว่าศูนย์) */
function readInt(n: number): string {
  if (n === 0) return '';
  if (n >= 1_000_000) {
    const high = Math.floor(n / 1_000_000);
    const low = n % 1_000_000;
    return `${readInt(high)}ล้าน${readGroup(low, true)}`;
  }
  return readGroup(n, false);
}

/** อ่านกลุ่มไม่เกินหกหลัก · hasHigher = มีหลักล้านนำหน้า (ใช้ตัดสิน "เอ็ด") */
function readGroup(n: number, hasHigher: boolean): string {
  if (n === 0) return '';
  const s = String(n);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const d = Number(s[i]);
    const place = s.length - 1 - i;
    if (d === 0) continue;
    if (place === 1) {
      out += d === 1 ? 'สิบ' : d === 2 ? 'ยี่สิบ' : `${DIGITS[d]}สิบ`;
    } else if (place === 0) {
      out += d === 1 && (n > 9 || hasHigher) ? 'เอ็ด' : DIGITS[d];
    } else {
      out += `${DIGITS[d]}${PLACES[place]}`;
    }
  }
  return out;
}

/** จำนวนเงินเป็นตัวอักษร เช่น 123456 → "หนึ่งพันสองร้อยสามสิบสี่บาทห้าสิบหกสตางค์" */
export function bahtText(satang: number): string {
  if (!Number.isSafeInteger(satang) || satang < 0) throw new RangeError('จำนวนเงินต้องเป็นจำนวนเต็มบวก');
  const baht = Math.floor(satang / 100);
  const st = satang % 100;
  if (baht === 0 && st === 0) return 'ศูนย์บาทถ้วน';
  const bahtPart = baht > 0 ? `${readInt(baht)}บาท` : '';
  return st === 0 ? `${bahtPart}ถ้วน` : `${bahtPart}${readGroup(st, false)}สตางค์`;
}

export const DOC_PREFIX = { credit_invoice: 'IV', tax_invoice: 'TX', abb: 'AB', receipt: 'RC' } as const;
export type DocType = keyof typeof DOC_PREFIX;

/** ปี พ.ศ. ของวันที่ (YYYY-MM-DD) */
export function buddhistYear(isoDate: string): string {
  return String(Number(isoDate.slice(0, 4)) + 543);
}

export function formatDocNo(docType: DocType, period: string, n: number): string {
  return `${DOC_PREFIX[docType]}${period}-${String(n).padStart(6, '0')}`;
}

/** ข้อความสาขาตามทะเบียนภาษี: 00000 → สำนักงานใหญ่ · 00012 → สาขาที่ 00012 */
export function taxBranchLabel(no: string | null | undefined): string {
  if (!no) return '';
  return no === '00000' ? 'สำนักงานใหญ่' : `สาขาที่ ${no}`;
}

/** เลขประจำตัวผู้เสียภาษีแบบอ่านง่าย 0-1055-12345-67-8 */
export function formatTaxId(id: string | null | undefined): string {
  if (!id || id.length !== 13) return id ?? '';
  return `${id[0]}-${id.slice(1, 5)}-${id.slice(5, 10)}-${id.slice(10, 12)}-${id[12]}`;
}
