-- Branch-wise accounts: the branch a voucher belongs to. Add-only: nullable, existing vouchers keep NULL (= the whole institute).
ALTER TABLE "vouchers" ADD COLUMN "branchId" TEXT;
CREATE INDEX "vouchers_instituteId_branchId_idx" ON "vouchers"("instituteId", "branchId");
