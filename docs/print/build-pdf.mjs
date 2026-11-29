// สร้าง PDF คู่มือพนักงานจาก staff-handbook.html ด้วย Chromium (จัดสระ/วรรณยุกต์และตัดคำภาษาไทยถูกต้อง)
//
//   npm i -D playwright && npx playwright install chromium   (ครั้งเดียว ถ้ายังไม่มี)
//   node docs/print/build-pdf.mjs
//
// ไม่อยากติดตั้งอะไร: เปิด staff-handbook.html ด้วย Chrome → Ctrl+P → บันทึกเป็น PDF (A4 · ติ๊กกราฟิกพื้นหลัง)
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, 'staff-handbook.html');
const out = join(here, 'staff-handbook.pdf');

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(pathToFileURL(src).href, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: out, format: 'A4', preferCSSPageSize: true, printBackground: true, tagged: true, outline: true });
  console.log(`สร้างแล้ว: ${out}`);
} finally {
  await browser.close();
}
