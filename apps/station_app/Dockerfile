# syntax=docker/dockerfile:1.7
#
# แอปเว็บ (Flutter) + Caddy: เสิร์ฟหน้าเว็บ ส่งต่อ /api ไปยัง API และออกใบรับรอง HTTPS อัตโนมัติ
# build จากรากของ repo:
#   docker build -f apps/station_app/Dockerfile -t fuel-web .
#
# ไม่กำหนด API_URL = แอปเรียก API ที่โดเมนเดียวกับหน้าเว็บ (/api/v1) ซึ่งเป็นค่าที่ใช้กับ docker compose
# ถ้าเครือข่ายตอน build มี proxy ที่ใช้ CA ของตัวเอง ส่งไฟล์ CA ได้ด้วย --secret id=ca,src=... (ไม่ถูกเก็บลง image)

FROM ubuntu:24.04 AS build
ARG FLUTTER_VERSION=3.50.1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git xz-utils unzip \
 && rm -rf /var/lib/apt/lists/*
ENV PATH=/opt/flutter/bin:$PATH \
    FLUTTER_SUPPRESS_ANALYTICS=true \
    PUB_CACHE=/opt/pub-cache

# ติดตั้ง Flutter และเครื่องมือสำหรับเว็บ
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then cp /run/secrets/ca /usr/local/share/ca-certificates/build-extra.crt && update-ca-certificates >/dev/null; fi \
 && curl -fsSL "https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_${FLUTTER_VERSION}-stable.tar.xz" | tar -xJ -C /opt \
 && git config --global --add safe.directory /opt/flutter \
 && flutter config --no-analytics --enable-web >/dev/null \
 && flutter precache --web \
 && rm -f /usr/local/share/ca-certificates/build-extra.crt && update-ca-certificates --fresh >/dev/null

WORKDIR /app
COPY apps/station_app/pubspec.yaml apps/station_app/pubspec.lock ./
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then cp /run/secrets/ca /usr/local/share/ca-certificates/build-extra.crt && update-ca-certificates >/dev/null; fi \
 && flutter pub get \
 && rm -f /usr/local/share/ca-certificates/build-extra.crt && update-ca-certificates --fresh >/dev/null

COPY apps/station_app ./
ARG API_URL=
RUN --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then cp /run/secrets/ca /usr/local/share/ca-certificates/build-extra.crt && update-ca-certificates >/dev/null; fi \
 && flutter build web --release --no-web-resources-cdn --no-wasm-dry-run ${API_URL:+--dart-define=API_URL=$API_URL} \
 && rm -f /usr/local/share/ca-certificates/build-extra.crt && update-ca-certificates --fresh >/dev/null

FROM caddy:2
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/build/web /srv
