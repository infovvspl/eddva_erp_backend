-- Branch-wise hostel: the branch a block, a resident and a complaint belongs to (rooms, beds, allotments, passes, attendance, fees... follow their block or resident).
-- Add-only: nullable, existing rows keep NULL (= the whole institute).
ALTER TABLE "hostel_blocks" ADD COLUMN "branch_id" TEXT;
CREATE INDEX "hostel_blocks_institute_id_branch_id_idx" ON "hostel_blocks"("institute_id", "branch_id");
ALTER TABLE "hostel_residents" ADD COLUMN "branch_id" TEXT;
CREATE INDEX "hostel_residents_institute_id_branch_id_idx" ON "hostel_residents"("institute_id", "branch_id");
ALTER TABLE "hostel_complaints" ADD COLUMN "branch_id" TEXT;
CREATE INDEX "hostel_complaints_institute_id_branch_id_idx" ON "hostel_complaints"("institute_id", "branch_id");
