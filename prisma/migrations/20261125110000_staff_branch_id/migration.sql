-- Branch-wise staff: the staff member's (main) branch. Add-only: nullable, existing rows keep NULL (= the whole institute).
ALTER TABLE "staff_members" ADD COLUMN "branch_id" TEXT;
CREATE INDEX "staff_members_institute_id_branch_id_idx" ON "staff_members"("institute_id", "branch_id");
