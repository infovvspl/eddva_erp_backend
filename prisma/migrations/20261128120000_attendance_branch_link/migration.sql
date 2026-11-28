-- Attendance on the platform sign-in: each attendance branch can mirror one ERP branch. Add-only: one nullable column and a unique
-- index (NULLs never collide). Existing rows keep NULL (= made on the module login, the whole institute). Nothing is copied or changed.
ALTER TABLE "attendance_branches" ADD COLUMN "erp_branch_id" TEXT;
CREATE UNIQUE INDEX "attendance_branches_institute_id_erp_branch_id_key" ON "attendance_branches"("institute_id", "erp_branch_id");
