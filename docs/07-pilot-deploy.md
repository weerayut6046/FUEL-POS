# 7. ติดตั้งใช้จริงที่ปั๊มนำร่อง

คู่มือนี้พาจากเซิร์ฟเวอร์เปล่าไปจนถึงพนักงานปิดกะด้วยมือถือได้ และวัดผล **ด่าน 2** ของแผน
(ปั๊มนำร่องปิดกะด้วยระบบ 30 วันติด ไม่กลับไปใช้สมุด)

```
 มือถือพนักงาน (APK) ─┐
 แท็บเล็ตผู้จัดการ    ─┼── HTTPS ──► Caddy (ใบรับรองอัตโนมัติ) ──► API ──► PostgreSQL
 คอมเจ้าของ (เว็บ)    ─┘                     │ แอปเว็บ                  │
                                              ▼                          ▼
                                     LINE OA แจ้งเตือน         งานสำรองข้อมูลทุกวัน ──► S3
                                                               รูปมิเตอร์ ──────────────► S3
```

---

## 1. สิ่งที่ต้องเตรียม

| สิ่งที่ต้องมี | รายละเอียด |
|---|---|
| เซิร์ฟเวอร์ | Linux (เช่น Ubuntu 24.04) 2 vCPU · RAM 4 GB · ดิสก์ 40 GB ในศูนย์ข้อมูล**ไทยหรือสิงคโปร์** เปิดพอร์ต 80 และ 443 |
| โดเมน | เช่น `app.ชื่อปั๊ม.co.th` ตั้ง DNS (A record) ชี้มาที่ IP เซิร์ฟเวอร์ |
| ที่เก็บไฟล์ S3 | bucket แบบ private ในภูมิภาคเดียวกัน (AWS S3, Cloudflare R2, DigitalOcean Spaces หรือที่รองรับ S3) + access key ที่ใช้ได้เฉพาะ bucket นี้ |
| LINE OA | สร้าง Messaging API channel ที่ LINE Developers |
| ข้อมูลปั๊ม | **ตารางแปลงระดับเป็นลิตรของทุกถัง** (ขอจากผู้ติดตั้งถัง) · เลขมิเตอร์ปัจจุบันทุกหัวจ่าย · ราคาน้ำมันวันนี้ · รายชื่อพนักงาน |
| ตัวเลขก่อนใช้ระบบ | จากสมุด/Excel 1 เดือน: จำนวนกะ เงินขาด/เกินรวม น้ำมันขาด/เกินรวม เวลาที่ใช้ปิดกะ (ใช้เทียบก่อน/หลัง) |

---

## 2. ติดตั้งบนเซิร์ฟเวอร์

```bash
# ติดตั้ง Docker (ครั้งเดียว)
curl -fsSL https://get.docker.com | sh

# ระหว่างที่ PR #2 ยังไม่ merge ระบบคลาวด์อยู่ใน branch นี้ (ดู docs/09 ข้อ 1)
git clone --branch claude/brave-thompson-2xg5yz https://github.com/weerayut6046/FUEL-POS.git && cd FUEL-POS/deploy
cp .env.example .env && chmod 600 .env
openssl rand -hex 24   # สร้างรหัสผ่าน 3 ชุด ใส่ POSTGRES_PASSWORD / FUEL_OWNER_PASSWORD / FUEL_APP_PASSWORD
nano .env              # ใส่ DOMAIN, S3_*, LINE_* (ดูคำอธิบายในไฟล์)
```

เลือกวิธีได้ image:

**ก. ใช้ image ที่ GitHub สร้างให้ (แนะนำ — เซิร์ฟเวอร์ไม่ต้อง build)**
ติด tag ที่ repo (`git tag v0.2.0 && git push origin v0.2.0`) → workflow "ออกรุ่น" จะ build ขึ้น GHCR ให้
แล้วในไฟล์ `.env` เปิดบรรทัด `API_IMAGE` / `WEB_IMAGE` จากนั้น

```bash
echo <GitHub token ที่มีสิทธิ์ read:packages> | docker login ghcr.io -u <github user> --password-stdin
docker compose pull && docker compose up -d
```

**ข. build บนเซิร์ฟเวอร์เอง**

```bash
docker compose up -d --build     # ครั้งแรกใช้เวลาประมาณ 5–10 นาที (ดาวน์โหลด Flutter)
```

ตรวจสถานะ:

```bash
docker compose ps                   # api ต้องเป็น healthy
curl https://<DOMAIN>/api/v1/health # {"ok":true,...}
```

เปิด `https://<DOMAIN>` ในเบราว์เซอร์ต้องเห็นหน้าเข้าสู่ระบบ (Caddy ออกใบรับรอง HTTPS ให้เองเมื่อ DNS ชี้ถูก)

---

## 3. เปิดบัญชีปั๊มนำร่อง

```bash
docker compose exec api node dist/scripts/create-tenant.js \
  --slug <รหัสปั๊ม> --name "<ชื่อปั๊ม>" --branch-name "<ชื่อสาขา>" \
  --owner owner --owner-name "<ชื่อเจ้าของ>" --password '<รหัสผ่านยาว ๆ>'
```

เข้าสู่ระบบด้วย รหัสปั๊ม / `owner` / รหัสผ่านที่ตั้ง — ปั๊มของเราเป็นลูกค้ารายหนึ่งเหมือนรายอื่น

## 4. ตั้งค่าปั๊ม (ทำตามรายการใน Dashboard)

หน้า **ภาพรวม → ต้องดูตอนนี้** จะแสดงสิ่งที่ยังขาดจนกว่าจะครบ กดที่รายการเพื่อไปหน้าตั้งค่า

1. **ราคาน้ำมัน** — ตั้งค่า → ราคาน้ำมัน → ประกาศราคาใหม่
2. **ถังและตารางแปลง** — เพิ่มถัง (ความจุ จุดสั่ง) แล้ววางตารางแปลงจาก Excel ของผู้ติดตั้ง (คอลัมน์ มม., ลิตร)
3. **หัวจ่าย** — รหัสหัว ตู้ที่ ถังที่ดูด และ "มิเตอร์วนรอบที่" (เช่น 1,000,000)
4. **ผู้ใช้** — เพิ่มผู้จัดการและพนักงานหน้าลาน (ใช้รหัสผ่านสั้นแบบ PIN ได้)
5. **LINE** — ดูข้อ 5
6. **วัดถังครั้งแรก** — สต็อกถัง → วัดถัง ทุกถัง (เป็นจุดตั้งต้นของการเทียบยอด)
7. **เปิดกะแรก** — จดมิเตอร์ต้นกะจากหน้าตู้ทุกหัวพร้อมรูป (กะถัดไประบบเติมให้จากปลายกะ)

## 5. LINE OA

1. LINE Developers → Messaging API channel → ออก **Channel access token** และดู **Channel secret**
2. ใส่ใน `.env` (`LINE_CHANNEL_ACCESS_TOKEN`, `LINE_CHANNEL_SECRET`) แล้ว `docker compose up -d api`
3. Webhook URL: `https://<DOMAIN>/api/v1/line/webhook` → กด Verify → เปิด Use webhook · ปิดข้อความตอบกลับอัตโนมัติของ OA
4. เจ้าของเพิ่มเพื่อน OA (หรือเชิญ OA เข้ากลุ่ม LINE ของปั๊ม) → ในแอป: ตั้งค่า → แจ้งเตือนทาง LINE → **สร้างรหัสเชื่อม** → พิมพ์รหัส 6 หลักในแชต
5. กด **ส่งข้อความทดสอบ** แล้วดูผลที่ "ข้อความล่าสุด"

## 6. แอปบนมือถือพนักงาน (Android)

1. ที่ GitHub repo → Settings → Secrets and variables → Actions → **Variables**: `API_URL` = `https://<DOMAIN>/api/v1`
2. (แนะนำ) สร้างกุญแจเซ็นแอปครั้งเดียว แล้วเก็บไฟล์และรหัสผ่านไว้ให้ดี — ถ้าหายจะอัปเดตแอปทับไม่ได้

   ```bash
   keytool -genkeypair -v -keystore upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload
   base64 -w0 upload.jks   # ใส่ใน secret ANDROID_KEYSTORE_BASE64
   ```

   Secrets: `ANDROID_KEYSTORE_BASE64` · `ANDROID_KEYSTORE_PASSWORD` · `ANDROID_KEY_ALIAS` (upload) · `ANDROID_KEY_PASSWORD`
3. ติด tag ใหม่ → ดาวน์โหลด `fuel-station-<tag>.apk` จากหน้า Releases
   (หรือจาก Actions → CI → artifact `fuel-station-apk` ของแต่ละ commit)
4. ติดตั้งบนมือถือ (อนุญาต "ติดตั้งแอปจากแหล่งที่ไม่รู้จัก") → เข้าสู่ระบบด้วยบัญชีพนักงาน

iPhone/แท็บเล็ต/คอม ใช้ผ่านเบราว์เซอร์ที่ `https://<DOMAIN>` ได้เลย (กด "เพิ่มไปยังหน้าจอโฮม" เพื่อเปิดเหมือนแอป)

## 7. สำรองข้อมูลและกู้ข้อมูล

บริการ `backup` สำรองทุกวันเวลา `BACKUP_HOUR` (ค่าเริ่มต้น 03:00 เวลาไทย) เก็บ `BACKUP_KEEP_DAYS` วัน
ทั้งในเซิร์ฟเวอร์ (volume `backups`) และบน S3 (`backups/`) — รูปมิเตอร์อยู่บน S3 อยู่แล้ว

```bash
docker compose logs backup                                   # ดูผลการสำรอง
docker compose exec backup node dist/scripts/backup.js       # สำรองทันที
docker compose exec backup node dist/scripts/backup.js --drill   # ซ้อมกู้: กู้ไฟล์ล่าสุดลงฐานชั่วคราว นับแถวเทียบ แล้วลบทิ้ง
docker compose cp backup:/data/backups ./backups-copy        # คัดลอกไฟล์สำรองออกมา
```

**ซ้อมกู้ก่อนเริ่มใช้จริง และเดือนละครั้ง** — ไฟล์สำรองที่ไม่เคยลองกู้ยังไม่รู้ว่าใช้ได้จริง

กู้ข้อมูลจริง (ข้อมูลหลังเวลาสำรองจะหาย):

```bash
docker compose stop api
docker compose exec backup sh -c 'pg_restore --clean --if-exists --no-owner --exit-on-error \
  --dbname "$BACKUP_DATABASE_URL" /data/backups/fuel_saas-<วันเวลา>.dump'
docker compose start api
```

เซิร์ฟเวอร์ใหม่ทั้งเครื่อง: ติดตั้งตามข้อ 2 ด้วยรหัสผ่านชุดเดิม → `backup.js --drill` จะดึงไฟล์ล่าสุดจาก S3 มาให้ → กู้ตามคำสั่งข้างบน

## 8. วัดผลด่าน 2 และเก็บกรณีศึกษา

หน้า **ภาพรวม → ผลการใช้ระบบ (ก่อน/หลัง)** (เจ้าของ/ผู้จัดการ)

- **ด่าน 2** นับวันที่ปิดกะด้วยระบบต่อเนื่อง (วันที่มีกะค้างไม่ส่งหรือไม่มีกะในระบบ = ตัดสาย) เป้าหมาย 30 วัน
- **กรอกตัวเลขก่อนใช้ระบบ** จากสมุด แล้วระบบเทียบให้: เงินขาด/เกินต่อกะ · เงินขาดต่อเดือน · กะที่เงินตรง ·
  น้ำมันขาด/เกินต่อถังต่อเดือน · % ของยอดขาย · เวลาปิดกะ · เจ้าของเห็นตัวเลขช้าแค่ไหน
- **คัดลอกสรุป** ไปวางใน LINE หรือเอกสารขายได้ทันที

ถ้าสายขาดบ่อยหรือพนักงานกลับไปใช้สมุด แปลว่าหน้าจอปิดกะยังใช้ยาก — ตามแผนให้หยุดแก้ตรงนี้ก่อนเริ่มเฟส 2

## 9. อัปเดตระบบ

```bash
cd FUEL-POS && git pull && cd deploy
docker compose pull && docker compose up -d     # แบบ ก.
docker compose up -d --build                    # แบบ ข.
```

migration ของฐานข้อมูลรันอัตโนมัติตอน API เริ่ม · ข้อมูลอยู่ใน volume ไม่หายเมื่ออัปเดต

## 10. ความปลอดภัยและ PDPA

- `.env` สิทธิ์ 600 · firewall เปิดเฉพาะ 22, 80, 443 · ฐานข้อมูลไม่เปิดพอร์ตออกนอกเครื่อง
- S3 bucket แบบ private · เข้ารหัสฝั่งผู้ให้บริการ (`S3_SSE`, ค่าเริ่มต้น AES256 บน AWS) · access key ใช้ได้เฉพาะ bucket นี้
- API ต่อฐานข้อมูลด้วยบทบาท `fuel_app` (ไม่ข้าม Row-Level Security) · งานสำรองใช้ `fuel_owner`
- ก่อนรับปั๊มรายที่ 2: ทำสัญญาประมวลผลข้อมูลส่วนบุคคล (เราเป็นผู้ประมวลผลข้อมูลแทนปั๊ม) และนโยบายว่าใครเข้าถึงข้อมูลลูกค้าได้

## 11. ปัญหาที่พบบ่อย

| อาการ | ตรวจ |
|---|---|
| เปิดเว็บไม่ได้ / ไม่มี HTTPS | DNS ชี้ IP ถูกไหม · พอร์ต 80/443 เปิดไหม · `docker compose logs web` |
| api ไม่ healthy | `docker compose logs api` — มักเป็นรหัสผ่านฐานข้อมูลใน `.env` ไม่ตรงกับตอนสร้างครั้งแรก |
| อัปโหลดรูปไม่ได้ | `S3_*` ใน `.env` · สิทธิ์ access key · `docker compose logs api` |
| LINE ไม่ส่ง | ตั้งค่า → แจ้งเตือนทาง LINE → ข้อความล่าสุด (บอกสาเหตุ) · token/secret · webhook Verify |
| พนักงานบันทึกแล้วขึ้น "รอส่ง" ค้าง | เน็ตที่ปั๊ม — ข้อมูลอยู่ในเครื่อง ส่งอัตโนมัติเมื่อเน็ตกลับ · กดสถานะมุมขวาบนดูรายการ |
