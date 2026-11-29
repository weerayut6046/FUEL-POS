import { one, Tx } from '../db/db.js';
import { buddhistYear, DocType, formatDocNo } from './money-text.js';

/**
 * ออกเลขที่เอกสารถัดไป — ต้องเรียกใน transaction เดียวกับการบันทึกเอกสาร
 * ล็อกแถวลำดับเลขไว้จนจบ transaction: สองเครื่องออกพร้อมกันได้เลขไม่ซ้ำ และถ้าบันทึกไม่สำเร็จเลขจะไม่ถูกใช้ (ไม่ข้ามเลข)
 */
export async function nextDocNo(tx: Tx, tenantId: string, branchId: string, docType: DocType, issueDate: string): Promise<string> {
  const period = buddhistYear(issueDate);
  await tx.query(
    `INSERT INTO document_sequences (tenant_id, branch_id, doc_type, period) VALUES ($1, $2, $3, $4)
     ON CONFLICT (branch_id, doc_type, period) DO NOTHING`,
    [tenantId, branchId, docType, period],
  );
  const row = await one<{ next_no: number }>(
    tx,
    'SELECT next_no FROM document_sequences WHERE branch_id = $1 AND doc_type = $2 AND period = $3 FOR UPDATE',
    [branchId, docType, period],
  );
  await tx.query('UPDATE document_sequences SET next_no = next_no + 1 WHERE branch_id = $1 AND doc_type = $2 AND period = $3', [
    branchId,
    docType,
    period,
  ]);
  return formatDocNo(docType, period, row.next_no);
}
