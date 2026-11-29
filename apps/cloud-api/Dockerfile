# syntax=docker/dockerfile:1.7
#
# ระบบหลังบ้าน (API) + งานสำรองข้อมูล — build จากรากของ repo:
#   docker build -f apps/cloud-api/Dockerfile -t fuel-api .
#
# ฐานของ image คือ postgres:16 เพื่อให้มี pg_dump / pg_restore เวอร์ชันตรงกับเซิร์ฟเวอร์ฐานข้อมูล
# (ใช้สำรองและซ้อมกู้ข้อมูล) แล้วใส่ Node.js จาก image ทางการ — ไม่ต้องติดตั้งแพ็กเกจเพิ่ม
#
# ถ้าเครือข่ายตอน build มี proxy ที่ใช้ CA ของตัวเอง ส่งไฟล์ CA ได้ด้วย
#   --secret id=ca,src=/path/to/ca.crt   (ไม่ถูกเก็บลง image)

ARG NODE_IMAGE=node:22-bookworm-slim
ARG PG_IMAGE=postgres:16-bookworm

FROM ${NODE_IMAGE} AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/pump-core/package.json packages/pump-core/
COPY apps/server/package.json apps/server/
COPY apps/pos-ui/package.json apps/pos-ui/
COPY apps/cloud-api/package.json apps/cloud-api/
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    npm ci --workspace @fuel-pos/cloud-api --include-workspace-root=false --no-audit --no-fund
COPY apps/cloud-api apps/cloud-api
RUN npm run build --workspace @fuel-pos/cloud-api
# เหลือเฉพาะไลบรารีที่ใช้ตอนรัน
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    npm prune --omit=dev --workspace @fuel-pos/cloud-api --include-workspace-root=false --no-audit --no-fund

FROM ${NODE_IMAGE} AS node

FROM ${PG_IMAGE}
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN useradd --system --uid 10001 --create-home app && mkdir -p /data/photos /data/backups && chown -R app /data
WORKDIR /app
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/apps/cloud-api/package.json ./package.json
COPY --from=build /src/apps/cloud-api/dist ./dist
COPY apps/cloud-api/migrations ./migrations
ENV NODE_ENV=production \
    TZ=Asia/Bangkok \
    PORT=8080 \
    PHOTO_DIR=/data/photos \
    BACKUP_DIR=/data/backups
USER app
EXPOSE 8080
# ไม่ใช้ entrypoint ของ postgres (image นี้ไม่ได้รันฐานข้อมูล)
ENTRYPOINT []
# รัน migration ก่อนทุกครั้ง (ข้ามไฟล์ที่รันแล้ว) แล้วเริ่ม API
CMD ["sh", "-c", "node dist/scripts/migrate.js && exec node dist/src/main.js"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
