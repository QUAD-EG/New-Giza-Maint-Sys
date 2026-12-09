---
name: postgres-migrations
description: Checklist for PostgreSQL schemas and migrations, including multi-tenant (SaaS) designs. Use when arch.json.stack.database is PostgreSQL.
tags: ["postgresql", "migrations", "multi-tenant", "database", "sql"]
---
# PostgreSQL migrations

## Schema
- [ ] Numbered forward-only files: `001_init.sql`, `002_*.sql`; each wrapped in `BEGIN; ... COMMIT;`.
- [ ] Idempotent where cheap (`CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`); keep a `schema_migrations` table of applied versions.
- [ ] Keys: `bigint GENERATED ALWAYS AS IDENTITY` or `uuid`; times as `timestamptz` (UTC); money as `numeric(12,2)`, never float.
- [ ] `NOT NULL`, `CHECK`, `UNIQUE` and foreign keys with explicit `ON DELETE`; an index for every FK and every query in the API contracts.

## Multi-tenant (saas-multi-tenant)
- [ ] State the model as an ADR: `tenant_id` column on every tenant-owned table (default) or schema per tenant.
- [ ] `tenant_id` in every unique constraint and composite index that is tenant-scoped.
- [ ] Row-level security policies (`ENABLE ROW LEVEL SECURITY`) or a tested repository layer that always filters by tenant; a test proves tenant A cannot read tenant B.
- [ ] Separate app role without superuser/BYPASSRLS.

## Safety
- [ ] Destructive changes (drop/rename) in two steps across releases; document the rollback.
- [ ] `DATABASE_URL` is an env var name only; never commit credentials.

## Verify
- [ ] Apply the migration twice on a scratch database and compare table and index counts with arch.json; paste real output. No local PostgreSQL = mark UNVERIFIED.
