-- The full student form for ERP admissions, and the link from a Student Fees student to its enrollment number.
ALTER TABLE "admission_applicants" ADD COLUMN "profile" JSONB;
ALTER TABLE "fee_students" ADD COLUMN "enrollment_number" TEXT;
CREATE UNIQUE INDEX "fee_students_institute_id_enrollment_number_key" ON "fee_students"("institute_id", "enrollment_number");
