-- ERP_ABSENCE_EMAIL: two NEW tables. Expand-only: nothing existing is touched.
CREATE TABLE "attendance_guardian_emails" (
    "id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "student_id" INTEGER NOT NULL,
    "email" TEXT NOT NULL,
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_guardian_emails_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "attendance_absence_emails" (
    "id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "student_id" INTEGER NOT NULL,
    "attendance_date" DATE NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_absence_emails_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "attendance_guardian_emails_student_id_key" ON "attendance_guardian_emails"("student_id");
CREATE INDEX "attendance_guardian_emails_institute_id_idx" ON "attendance_guardian_emails"("institute_id");
CREATE UNIQUE INDEX "attendance_absence_emails_student_id_attendance_date_key" ON "attendance_absence_emails"("student_id", "attendance_date");
CREATE INDEX "attendance_absence_emails_institute_id_attendance_date_idx" ON "attendance_absence_emails"("institute_id", "attendance_date");
