-- The ERP's synced copy of each platform tenant's ENABLED modules (owner's decision 20 Nov 2026: the platform is the single
-- master for modules; the ERP checks this copy on every request, for old-style and platform logins).
-- ADD-ONLY (data-safety rule): two new NULLABLE columns; no existing row or value is changed. NULL = not synced yet, the old
-- rules apply. Filled only by POST /internal/platform/tenants when the platform sends `modules`.

-- AlterTable
ALTER TABLE "erp_tenants" ADD COLUMN "enabled_modules" JSONB;
ALTER TABLE "erp_tenants" ADD COLUMN "modules_synced_at" TIMESTAMP(3);
