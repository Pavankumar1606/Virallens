#!/bin/bash
# Runs once, when the database volume is first created.
# The app connects as a dedicated NON-superuser role so that row-level
# security is enforced (superusers and BYPASSRLS roles skip RLS policies).
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v app_password="$POSTGRES_APP_PASSWORD" <<'SQL'
CREATE ROLE virallens_app LOGIN PASSWORD :'app_password' NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
CREATE DATABASE virallens OWNER virallens_app;
\connect virallens
-- pgvector must be created by a superuser; everything else is owned by the app role.
CREATE EXTENSION IF NOT EXISTS vector;
ALTER SCHEMA public OWNER TO virallens_app;
SQL
