#!/bin/sh
# สร้างบทบาทและฐานข้อมูลตอนเริ่ม PostgreSQL ครั้งแรก (docker-entrypoint-initdb.d)
#   fuel_owner  เจ้าของตาราง — migration / สำรองข้อมูล / ซ้อมกู้ (CREATEDB ไว้สร้างฐานชั่วคราว)
#   fuel_app    บทบาทที่ API ใช้ — ไม่ใช่เจ้าของตาราง Row-Level Security จึงมีผล
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_pw="$FUEL_OWNER_PASSWORD" -v app_pw="$FUEL_APP_PASSWORD" <<'SQL'
CREATE ROLE fuel_owner LOGIN CREATEDB PASSWORD :'owner_pw';
CREATE ROLE fuel_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'app_pw';
CREATE DATABASE fuel_saas OWNER fuel_owner;
GRANT CONNECT ON DATABASE fuel_saas TO fuel_app;
SQL
