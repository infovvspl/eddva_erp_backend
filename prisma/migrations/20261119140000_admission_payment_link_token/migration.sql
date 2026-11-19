-- Parent payment links need an unguessable token (fix/erp-admission-payment-link).
-- Expand-only: two nullable columns, no default, no backfill (catalogue change only, no table rewrite).
ALTER TABLE "admission_applications" ADD COLUMN "public_payment_token_hash" TEXT;
ALTER TABLE "admission_applications" ADD COLUMN "public_payment_token_expires_at" TIMESTAMP(3);
