-- =============================================================================
-- เฟส 2: ลูกค้าเครดิต รถฟลีต ใบสั่งน้ำมัน วางบิล ติดตามหนี้ และใบกำกับภาษี
-- =============================================================================
--
-- กติกาเพิ่มเติม:
--   - ใบสั่งน้ำมัน (ขายเชื่อ) เป็นตัวเลขเงิน → เพิ่มอย่างเดียว แก้/ยกเลิก = เพิ่มรายการต่อสาย
--   - เลขที่เอกสาร (ใบกำกับภาษี ใบเสร็จ) เรียงต่อเนื่องไม่ข้าม ต่อสาขา ต่อประเภท ต่อปี
--     ออกเลขใน transaction เดียวกับเอกสาร ถ้าบันทึกไม่สำเร็จเลขจะไม่ถูกใช้
--   - ใบกำกับภาษีที่ออกแล้วแก้ไขไม่ได้ ทำได้อย่างเดียวคือ "ยกเลิก" พร้อมเหตุผล (เลขที่ยังคงอยู่)
--     แล้วออกฉบับใหม่ที่อ้างฉบับเดิม — ข้อมูลผู้ขาย/ผู้ซื้อถูกคัดลอกเก็บไว้ ณ วันที่ออก
-- =============================================================================

-- ---------------------------------------------------------------------------
-- ข้อมูลผู้ประกอบการสำหรับใบกำกับภาษี
-- ---------------------------------------------------------------------------

ALTER TABLE tenant_settings
  ADD COLUMN legal_name      text,
  ADD COLUMN tax_id          text CHECK (tax_id ~ '^\d{13}$'),
  ADD COLUMN vat_registered  boolean NOT NULL DEFAULT true,
  -- อัตราภาษี (basis point): 700 = 7.00%
  ADD COLUMN vat_rate_bp     integer NOT NULL DEFAULT 700 CHECK (vat_rate_bp BETWEEN 0 AND 3000),
  -- แจ้งเตือนลูกหนี้เกินกำหนด/เกินวงเงินในสรุปประจำวัน
  ADD COLUMN credit_alerts   boolean NOT NULL DEFAULT true;

-- สาขาตามทะเบียนภาษี: 00000 = สำนักงานใหญ่ · ชื่อผู้ประกอบการของสาขา (ถ้าต่างจากของลูกค้า เช่น คนละบริษัท)
ALTER TABLE branches
  ADD COLUMN tax_branch_no text NOT NULL DEFAULT '00000' CHECK (tax_branch_no ~ '^\d{5}$'),
  ADD COLUMN legal_name    text;

-- ---------------------------------------------------------------------------
-- ลูกค้า (ใช้ทั้งลูกค้าเครดิต และลูกค้าที่ขอใบกำกับภาษีเต็มรูปเป็นประจำ)
-- ---------------------------------------------------------------------------

CREATE TABLE customers (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  code                 text NOT NULL CHECK (length(code) BETWEEN 1 AND 20),
  name                 text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  tax_id               text CHECK (tax_id ~ '^\d{13}$'),
  -- สาขาของผู้ซื้อ (นิติบุคคลที่จด VAT): 00000 = สำนักงานใหญ่ · null = บุคคลธรรมดา/ไม่ระบุ
  tax_branch_no        text CHECK (tax_branch_no ~ '^\d{5}$'),
  address              text,
  phone                text,
  contact_name         text,
  email                text,
  is_credit            boolean NOT NULL DEFAULT false,
  -- วงเงินเครดิต (สตางค์) · null = ไม่จำกัด
  credit_limit_satang  bigint CHECK (credit_limit_satang >= 0),
  credit_days          integer NOT NULL DEFAULT 30 CHECK (credit_days BETWEEN 0 AND 365),
  -- ระงับเครดิตชั่วคราว (ค้างชำระ) — แอปเตือนก่อนเติม
  on_hold              boolean NOT NULL DEFAULT false,
  active               boolean NOT NULL DEFAULT true,
  note                 text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE customer_vehicles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  customer_id  uuid NOT NULL,
  plate        text NOT NULL CHECK (length(plate) BETWEEN 1 AND 20),
  province     text,
  note         text,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (customer_id, plate),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- ใบสั่งน้ำมัน / ขายเชื่อ (เพิ่มอย่างเดียว)
-- ---------------------------------------------------------------------------

CREATE TABLE credit_sales (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL,
  root_id        uuid NOT NULL,
  branch_id      uuid NOT NULL,
  shift_id       uuid NOT NULL,
  customer_id    uuid NOT NULL,
  vehicle_id     uuid,
  plate          text,
  attendant_id   uuid NOT NULL,
  fuel_type_id   uuid NOT NULL,
  litres         numeric(14, 3) NOT NULL CHECK (litres >= 0),
  -- ราคาที่ตรึงไว้ในกะ (รวม VAT)
  price_satang   bigint NOT NULL CHECK (price_satang >= 0),
  amount_satang  bigint NOT NULL CHECK (amount_satang >= 0),
  -- เลขที่ใบสั่งน้ำมันที่คนขับยื่น · เลขไมล์
  slip_no        text,
  odometer       integer CHECK (odometer >= 0),
  photo_id       uuid,
  -- ณ เวลาบันทึก ยอดค้างรวมรายการนี้เกินวงเงิน (บันทึกไว้เสมอ เพราะน้ำมันออกไปแล้ว)
  over_limit     boolean NOT NULL DEFAULT false,
  voided         boolean NOT NULL DEFAULT false,
  supersedes_id  uuid UNIQUE REFERENCES credit_sales (id),
  reason         text,
  recorded_by    uuid NOT NULL,
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  device_at      timestamptz,
  UNIQUE (tenant_id, id),
  CHECK ((supersedes_id IS NULL) = (root_id = id)),
  CHECK (supersedes_id IS NULL OR length(coalesce(reason, '')) > 0),
  CHECK (voided OR (litres > 0 AND amount_satang > 0)),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES shifts (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES customer_vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, attendant_id) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, fuel_type_id) REFERENCES fuel_types (tenant_id, id),
  FOREIGN KEY (tenant_id, photo_id) REFERENCES photos (tenant_id, id),
  FOREIGN KEY (tenant_id, recorded_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX credit_sales_customer_idx ON credit_sales (customer_id, recorded_at);
CREATE INDEX credit_sales_shift_idx ON credit_sales (shift_id);
CREATE INDEX credit_sales_root_idx ON credit_sales (root_id);

CREATE TRIGGER credit_sales_append_only BEFORE UPDATE ON credit_sales FOR EACH ROW EXECUTE FUNCTION forbid_ledger_update();

CREATE VIEW credit_sales_current WITH (security_invoker = true) AS
  SELECT c.* FROM credit_sales c
  WHERE NOT EXISTS (SELECT 1 FROM credit_sales s WHERE s.supersedes_id = c.id);

-- ---------------------------------------------------------------------------
-- เลขที่เอกสาร (เรียงต่อเนื่องไม่ข้าม)
-- ---------------------------------------------------------------------------

CREATE TABLE document_sequences (
  tenant_id  uuid NOT NULL,
  branch_id  uuid NOT NULL,
  doc_type   text NOT NULL CHECK (doc_type IN ('credit_invoice', 'tax_invoice', 'abb', 'receipt')),
  -- ปี พ.ศ. ของวันที่เอกสาร
  period     text NOT NULL CHECK (period ~ '^\d{4}$'),
  next_no    integer NOT NULL DEFAULT 1 CHECK (next_no > 0),
  PRIMARY KEY (branch_id, doc_type, period),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id)
);

-- ---------------------------------------------------------------------------
-- ใบกำกับภาษี / ใบแจ้งหนี้
--   credit_invoice  ใบแจ้งหนี้/ใบกำกับภาษี — วางบิลลูกค้าเครดิต จากใบสั่งน้ำมันที่เลือก
--   tax_invoice     ใบกำกับภาษีเต็มรูป — ขายเงินสดที่ลูกค้าขอใบกำกับ
--   abb             ใบกำกับภาษีอย่างย่อ
-- ---------------------------------------------------------------------------

CREATE TABLE tax_invoices (
  id               uuid PRIMARY KEY,
  tenant_id        uuid NOT NULL,
  branch_id        uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('credit_invoice', 'tax_invoice', 'abb')),
  doc_no           text NOT NULL,
  issue_date       date NOT NULL,
  customer_id      uuid,
  -- ข้อมูลผู้ซื้อ/ผู้ขาย ณ วันที่ออก (แก้ข้อมูลลูกค้าภายหลังไม่กระทบเอกสาร)
  buyer_name       text,
  buyer_tax_id     text,
  buyer_branch_no  text,
  buyer_address    text,
  seller_name      text NOT NULL,
  seller_tax_id    text,
  seller_branch_no text NOT NULL,
  seller_address   text,
  vat_registered   boolean NOT NULL,
  vat_rate_bp      integer NOT NULL,
  subtotal_satang  bigint NOT NULL CHECK (subtotal_satang >= 0),
  vat_satang       bigint NOT NULL CHECK (vat_satang >= 0),
  total_satang     bigint NOT NULL CHECK (total_satang > 0),
  due_date         date,
  vehicle_plate    text,
  shift_id         uuid,
  note             text,
  status           text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
  cancelled_at     timestamptz,
  cancelled_by     uuid,
  cancel_reason    text,
  replaces_id      uuid REFERENCES tax_invoices (id),
  issued_by        uuid NOT NULL,
  issued_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (branch_id, doc_no),
  CHECK (total_satang = subtotal_satang + vat_satang),
  CHECK (kind <> 'credit_invoice' OR customer_id IS NOT NULL),
  CHECK (kind <> 'tax_invoice' OR buyer_name IS NOT NULL),
  CHECK (status = 'issued' OR (cancelled_at IS NOT NULL AND length(coalesce(cancel_reason, '')) > 0)),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES shifts (tenant_id, id),
  FOREIGN KEY (tenant_id, issued_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, cancelled_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX tax_invoices_branch_date_idx ON tax_invoices (branch_id, issue_date);
CREATE INDEX tax_invoices_customer_idx ON tax_invoices (customer_id, issue_date);

-- เปลี่ยนได้ทางเดียว: issued → cancelled (คอลัมน์อื่นห้ามแตะ)
CREATE FUNCTION tax_documents_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.status <> 'issued' OR NEW.status <> 'cancelled' THEN
    RAISE EXCEPTION 'เอกสารที่ออกแล้วแก้ไขไม่ได้ ทำได้เฉพาะยกเลิก' USING ERRCODE = 'P0001', HINT = 'append_only';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'cancelled_at' - 'cancelled_by' - 'cancel_reason')
     IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') THEN
    RAISE EXCEPTION 'เอกสารที่ออกแล้วแก้ไขไม่ได้ ทำได้เฉพาะยกเลิก' USING ERRCODE = 'P0001', HINT = 'append_only';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tax_invoices_guard BEFORE UPDATE ON tax_invoices FOR EACH ROW EXECUTE FUNCTION tax_documents_guard();

CREATE TABLE tax_invoice_lines (
  tenant_id          uuid NOT NULL,
  invoice_id         uuid NOT NULL,
  line_no            smallint NOT NULL CHECK (line_no > 0),
  fuel_type_id       uuid,
  description        text NOT NULL,
  quantity           numeric(14, 3) NOT NULL CHECK (quantity > 0),
  unit_price_satang  bigint NOT NULL CHECK (unit_price_satang >= 0),
  -- ยอดรวม VAT ของบรรทัด
  amount_satang      bigint NOT NULL CHECK (amount_satang > 0),
  PRIMARY KEY (invoice_id, line_no),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES tax_invoices (tenant_id, id),
  FOREIGN KEY (tenant_id, fuel_type_id) REFERENCES fuel_types (tenant_id, id)
);
CREATE TRIGGER tax_invoice_lines_append_only BEFORE UPDATE ON tax_invoice_lines FOR EACH ROW EXECUTE FUNCTION forbid_ledger_update();

-- ใบสั่งน้ำมันที่ถูกวางบิลในใบแจ้งหนี้ — ยกเลิกใบแจ้งหนี้ = ปล่อยใบสั่งกลับไปรอวางบิล (released)
CREATE TABLE tax_invoice_sources (
  tenant_id            uuid NOT NULL,
  invoice_id           uuid NOT NULL,
  credit_sale_root_id  uuid NOT NULL,
  released             boolean NOT NULL DEFAULT false,
  PRIMARY KEY (invoice_id, credit_sale_root_id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES tax_invoices (tenant_id, id),
  FOREIGN KEY (tenant_id, credit_sale_root_id) REFERENCES credit_sales (tenant_id, id)
);
-- ใบสั่งหนึ่งใบอยู่ในใบแจ้งหนี้ที่ใช้งานได้แค่ใบเดียว
CREATE UNIQUE INDEX tax_invoice_sources_active_uq ON tax_invoice_sources (credit_sale_root_id) WHERE NOT released;

-- ---------------------------------------------------------------------------
-- รับชำระหนี้ (ใบเสร็จรับเงิน)
-- ---------------------------------------------------------------------------

CREATE TABLE customer_payments (
  id             uuid PRIMARY KEY,
  tenant_id      uuid NOT NULL,
  branch_id      uuid NOT NULL,
  customer_id    uuid NOT NULL,
  receipt_no     text NOT NULL,
  paid_on        date NOT NULL,
  amount_satang  bigint NOT NULL CHECK (amount_satang > 0),
  method         text NOT NULL CHECK (method IN ('cash', 'transfer', 'cheque', 'card', 'other')),
  reference      text,
  note           text,
  status         text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
  cancelled_at   timestamptz,
  cancelled_by   uuid,
  cancel_reason  text,
  recorded_by    uuid NOT NULL,
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (branch_id, receipt_no),
  CHECK (status = 'issued' OR (cancelled_at IS NOT NULL AND length(coalesce(cancel_reason, '')) > 0)),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, recorded_by) REFERENCES users (tenant_id, id),
  FOREIGN KEY (tenant_id, cancelled_by) REFERENCES users (tenant_id, id)
);
CREATE INDEX customer_payments_customer_idx ON customer_payments (customer_id, paid_on);
CREATE TRIGGER customer_payments_guard BEFORE UPDATE ON customer_payments FOR EACH ROW EXECUTE FUNCTION tax_documents_guard();

CREATE TABLE payment_allocations (
  tenant_id      uuid NOT NULL,
  payment_id     uuid NOT NULL,
  invoice_id     uuid NOT NULL,
  amount_satang  bigint NOT NULL CHECK (amount_satang > 0),
  PRIMARY KEY (payment_id, invoice_id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES customer_payments (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES tax_invoices (tenant_id, id)
);
CREATE INDEX payment_allocations_invoice_idx ON payment_allocations (invoice_id);
CREATE TRIGGER payment_allocations_append_only BEFORE UPDATE ON payment_allocations FOR EACH ROW EXECUTE FUNCTION forbid_ledger_update();

-- ยอดคงค้างของใบแจ้งหนี้ (นับเฉพาะใบเสร็จที่ไม่ถูกยกเลิก)
CREATE VIEW invoice_balances WITH (security_invoker = true) AS
  SELECT i.id AS invoice_id, i.tenant_id, i.customer_id, i.branch_id, i.kind, i.status, i.issue_date, i.due_date,
         i.total_satang,
         coalesce((SELECT sum(a.amount_satang) FROM payment_allocations a
                   JOIN customer_payments p ON p.id = a.payment_id
                   WHERE a.invoice_id = i.id AND p.status = 'issued'), 0)::bigint AS paid_satang
  FROM tax_invoices i;

-- ---------------------------------------------------------------------------
-- RLS · สิทธิ์ · ประวัติ
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'customers', 'customer_vehicles', 'credit_sales', 'document_sequences', 'tax_invoices',
    'tax_invoice_lines', 'tax_invoice_sources', 'customer_payments', 'payment_allocations'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant())',
      t);
  END LOOP;
END
$$;

CREATE TRIGGER customers_audit         AFTER INSERT OR UPDATE ON customers         FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER customer_vehicles_audit AFTER INSERT OR UPDATE ON customer_vehicles FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER tax_invoices_audit      AFTER UPDATE ON tax_invoices                FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER customer_payments_audit AFTER UPDATE ON customer_payments           FOR EACH ROW EXECUTE FUNCTION audit_row();

GRANT SELECT, INSERT, UPDATE ON customers, customer_vehicles TO fuel_app;
GRANT SELECT, INSERT ON credit_sales, tax_invoice_lines, payment_allocations TO fuel_app;
GRANT SELECT, INSERT ON document_sequences TO fuel_app;
GRANT UPDATE (next_no) ON document_sequences TO fuel_app;
GRANT SELECT, INSERT ON tax_invoices, customer_payments TO fuel_app;
GRANT UPDATE (status, cancelled_at, cancelled_by, cancel_reason) ON tax_invoices, customer_payments TO fuel_app;
GRANT SELECT, INSERT ON tax_invoice_sources TO fuel_app;
GRANT UPDATE (released) ON tax_invoice_sources TO fuel_app;
GRANT SELECT ON credit_sales_current, invoice_balances TO fuel_app;
