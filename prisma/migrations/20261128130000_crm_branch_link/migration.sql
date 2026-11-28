-- Sales CRM on the platform sign-in: each CRM branch can mirror one ERP branch. Add-only: one nullable column and a unique index
-- (NULLs never collide). Existing rows keep NULL (= made on the module login, the whole institute). Nothing is copied or changed.
ALTER TABLE "crm_branches" ADD COLUMN "erp_branch_id" TEXT;
CREATE UNIQUE INDEX "crm_branches_institute_id_erp_branch_id_key" ON "crm_branches"("institute_id", "erp_branch_id");
