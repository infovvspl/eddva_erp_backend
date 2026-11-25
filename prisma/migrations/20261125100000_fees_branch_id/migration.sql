-- Branch-wise fees (owner, 24 Nov 2026): a fee student and a fee payment belong to ONE branch.
-- ADD-ONLY (data-safety rule): a nullable branch_id and an index on (institute_id, branch_id) for the two tables, exactly like
-- the Front Office and Admission tables (20261114000100). No table rewrite, no data change: every existing row keeps branch_id
-- NULL, which means "the whole institute" (only a grant that reaches the whole institute sees it). Classes and fee structures stay
-- institute-wide settings on purpose. Giving existing rows a branch is a back-fill and needs the owner's approval after a dry run.

-- AlterTable
ALTER TABLE "fee_students" ADD COLUMN "branch_id" TEXT;
ALTER TABLE "fee_payments_classwise" ADD COLUMN "branch_id" TEXT;

-- CreateIndex
CREATE INDEX "fee_students_institute_id_branch_id_idx" ON "fee_students"("institute_id", "branch_id");
CREATE INDEX "fee_payments_classwise_institute_id_branch_id_idx" ON "fee_payments_classwise"("institute_id", "branch_id");
