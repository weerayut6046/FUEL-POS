/**
 * ตั้งรหัสผ่านใหม่ให้ผู้ใช้ (ใช้เมื่อเจ้าของปั๊มลืมรหัสผ่านของตัวเอง — ผู้ใช้อื่นให้เจ้าของ/ผู้จัดการตั้งใหม่ในแอป)
 * ทำงานใต้ RLS ด้วยบทบาทเดียวกับ API · ออกจากระบบทุกเครื่องของผู้ใช้นั้น · บันทึกในประวัติการแก้ไขตั้งค่า
 *
 *   npm run user:reset-password -w @fuel-pos/cloud-api -- --slug banna --username owner --password 'รหัสผ่านใหม่'
 *   docker compose exec api node dist/scripts/reset-password.js --slug banna --username owner --password '...'
 */
import { parseArgs } from 'node:util';

import { hashPassword } from '../src/auth/crypto.js';
import { loadConfig } from '../src/config.js';
import { Db } from '../src/db/db.js';

const { values } = parseArgs({
  options: {
    slug: { type: 'string' },
    username: { type: 'string', default: 'owner' },
    password: { type: 'string' },
  },
});

if (!values.slug || !values.password) {
  console.error('ต้องระบุ --slug <รหัสปั๊ม> --password <รหัสผ่านใหม่> (และ --username ถ้าไม่ใช่ owner)');
  process.exit(1);
}
if (values.password.length < 8) {
  console.error('รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร');
  process.exit(1);
}

const db = new Db(loadConfig().databaseUrl, 2);

async function main() {
  const [row] = await db.query<{ tenant_id: string; user_id: string }>('SELECT tenant_id, user_id FROM app_login_lookup($1, $2)', [
    values.slug,
    values.username,
  ]);
  if (!row) throw new Error(`ไม่พบผู้ใช้ "${values.username}" ในปั๊มรหัส "${values.slug}"`);
  const hash = await hashPassword(values.password!);
  await db.withTenant({ tenantId: row.tenant_id, userId: row.user_id }, async (tx) => {
    await tx.query('UPDATE users SET password_hash = $2, active = true, updated_at = now() WHERE id = $1', [row.user_id, hash]);
    await tx.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [row.user_id]);
  });
  console.log(`ตั้งรหัสผ่านใหม่ให้ ${values.username} (ปั๊ม ${values.slug}) แล้ว — ออกจากระบบทุกเครื่องของผู้ใช้นี้แล้ว`);
}

main()
  .catch((err: Error) => {
    console.error('ตั้งรหัสผ่านไม่สำเร็จ:', err.message);
    process.exitCode = 1;
  })
  .finally(() => db.close());
