// สร้าง PDF คู่มือฉบับพิมพ์ (พนักงาน · เจ้าของ) จาก HTML ด้วย Chromium (จัดสระ/วรรณยุกต์และตัดคำภาษาไทยถูกต้อง)
//
//   npm i -D playwright && npx playwright install chromium   (ครั้งเดียว ถ้ายังไม่มี)
//   node docs/print/build-pdf.mjs                    (ทุกเล่ม)
//   node docs/print/build-pdf.mjs owner-handbook     (เฉพาะเล่ม)
//
// ไม่อยากติดตั้งอะไร: เปิดไฟล์ .html ด้วย Chrome → Ctrl+P → บันทึกเป็น PDF (A4 · ติ๊กกราฟิกพื้นหลัง)
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const books = process.argv.slice(2).length ? process.argv.slice(2) : ['staff-handbook', 'owner-handbook'];

const browser = await chromium.launch();
try {
  for (const name of books) {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(join(here, `${name}.html`)).href, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const out = join(here, `${name}.pdf`);
    await page.pdf({ path: out, format: 'A4', preferCSSPageSize: true, printBackground: true, tagged: true, outline: true });
    await page.close();
    console.log(`สร้างแล้ว: ${out}`);
  }
} finally {
  await browser.close();
}
