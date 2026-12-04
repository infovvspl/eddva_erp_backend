-- ERP_FEE_STRUCTURE_APPROVAL: a NEW table. Expand-only: nothing existing is touched.
CREATE TABLE "student_fee_structure_approvals" (
    "structure_id" INTEGER NOT NULL,
    "institute_id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "approved_by" TEXT NOT NULL,
    "approved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_fee_structure_approvals_pkey" PRIMARY KEY ("structure_id")
);

CREATE INDEX "student_fee_structure_approvals_institute_id_idx" ON "student_fee_structure_approvals"("institute_id");
