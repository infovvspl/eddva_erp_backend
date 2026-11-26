-- B10 (onboarding plan): the platform's institute code and GSTIN, copied into the ERP with the tenant.
-- ADD-ONLY (data-safety rule): two new NULLABLE columns; no existing row or value is changed. NULL = not sent by the
-- platform (every existing tenant): invoices then print no GSTIN line, and numbering stays as it is.

-- AlterTable
ALTER TABLE "erp_tenants" ADD COLUMN "code" TEXT;
ALTER TABLE "erp_tenants" ADD COLUMN "gstin" TEXT;
