-- =============================================================================
-- ตัวเลขตั้งต้นก่อนใช้ระบบ (จากสมุด/Excel) — ใช้เทียบ "ก่อน/หลัง" เป็นกรณีศึกษาสำหรับขาย
-- แผนกำหนดให้เก็บ 1 เดือน: เงินขาดเกินต่อกะ · น้ำมันขาดเกินต่อถัง · เวลาที่ใช้ปิดกะ
-- =============================================================================

CREATE TABLE pilot_baselines (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL,
  branch_id             uuid NOT NULL,
  period_from           date NOT NULL,
  period_to             date NOT NULL,
  -- แหล่งที่มา เช่น "สมุดปิดกะ ต.ค. 69"
  source                text,
  shift_count           integer NOT NULL CHECK (shift_count > 0),
  -- เงินขาดรวม / เงินเกินรวม ทั้งช่วง (สตางค์ เป็นบวก)
  cash_short_satang     bigint NOT NULL DEFAULT 0 CHECK (cash_short_satang >= 0),
  cash_over_satang      bigint NOT NULL DEFAULT 0 CHECK (cash_over_satang >= 0),
  -- จำนวนกะที่เงินไม่ตรง (ถ้ามีบันทึก)
  shifts_with_diff      integer CHECK (shifts_with_diff >= 0),
  -- น้ำมันทั้งช่วง: ลิตรที่ขาย และขาด(−)/เกิน(+) รวมทุกถัง
  fuel_sold_litres      numeric(14, 3) CHECK (fuel_sold_litres >= 0),
  fuel_variance_litres  numeric(14, 3),
  tank_count            integer CHECK (tank_count > 0),
  -- เวลาที่ใช้ปิดกะโดยเฉลี่ย (นาที) และเจ้าของเห็นตัวเลขหลังปิดกะกี่ชั่วโมง
  close_minutes         numeric(6, 1) CHECK (close_minutes >= 0),
  report_delay_hours    numeric(6, 1) CHECK (report_delay_hours >= 0),
  note                  text,
  created_by            uuid NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (branch_id),
  CHECK (period_from <= period_to),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id)
);

ALTER TABLE pilot_baselines ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON pilot_baselines
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

CREATE TRIGGER pilot_baselines_audit AFTER INSERT OR UPDATE ON pilot_baselines
  FOR EACH ROW EXECUTE FUNCTION audit_row();

GRANT SELECT, INSERT, UPDATE ON pilot_baselines TO fuel_app;

-- ดัชนีสำหรับรายงาน: เวลาเปลี่ยนสถานะกะ
CREATE INDEX shift_events_action_idx ON shift_events (shift_id, action, at);
