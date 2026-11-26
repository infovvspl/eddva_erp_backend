-- WP3a, step 2 of 2: a nullable branch_id and an index on (institute_id, branch_id) for every Front Office and Admission
-- table that already has an institute_id (27 tables). Expand-only: ADD COLUMN without a default is a metadata change in
-- PostgreSQL (no table rewrite, no data change); every existing row keeps branch_id NULL, which means "no branch".

-- AlterTable
ALTER TABLE "admission_academic_sessions" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_applicants" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_applications" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_dynamic_roles" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_enquiries" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_entrance_tests" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_fee_structures" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_merit_lists" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_notifications" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_programs" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_sso_sessions" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "admission_user_dynamic_roles" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_appointments" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_attachments" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_availability_slots" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_complaint_updates" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_complaints" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_departments" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_dynamic_roles" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_employees" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_enquiries" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_enquiry_followups" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_notifications" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_sso_sessions" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_user_dynamic_roles" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_visitor_logs" ADD COLUMN     "branch_id" TEXT;

-- AlterTable
ALTER TABLE "front_office_visitors" ADD COLUMN     "branch_id" TEXT;

-- CreateIndex
CREATE INDEX "admission_academic_sessions_institute_id_branch_id_idx" ON "admission_academic_sessions"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_applicants_institute_id_branch_id_idx" ON "admission_applicants"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_applications_institute_id_branch_id_idx" ON "admission_applications"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_dynamic_roles_institute_id_branch_id_idx" ON "admission_dynamic_roles"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_enquiries_institute_id_branch_id_idx" ON "admission_enquiries"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_entrance_tests_institute_id_branch_id_idx" ON "admission_entrance_tests"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_fee_structures_institute_id_branch_id_idx" ON "admission_fee_structures"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_merit_lists_institute_id_branch_id_idx" ON "admission_merit_lists"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_notifications_institute_id_branch_id_idx" ON "admission_notifications"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_programs_institute_id_branch_id_idx" ON "admission_programs"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_sso_sessions_institute_id_branch_id_idx" ON "admission_sso_sessions"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "admission_user_dynamic_roles_institute_id_branch_id_idx" ON "admission_user_dynamic_roles"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_appointments_institute_id_branch_id_idx" ON "front_office_appointments"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_attachments_institute_id_branch_id_idx" ON "front_office_attachments"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_availability_slots_institute_id_branch_id_idx" ON "front_office_availability_slots"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_complaint_updates_institute_id_branch_id_idx" ON "front_office_complaint_updates"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_complaints_institute_id_branch_id_idx" ON "front_office_complaints"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_departments_institute_id_branch_id_idx" ON "front_office_departments"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_dynamic_roles_institute_id_branch_id_idx" ON "front_office_dynamic_roles"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_employees_institute_id_branch_id_idx" ON "front_office_employees"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_enquiries_institute_id_branch_id_idx" ON "front_office_enquiries"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_enquiry_followups_institute_id_branch_id_idx" ON "front_office_enquiry_followups"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_notifications_institute_id_branch_id_idx" ON "front_office_notifications"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_sso_sessions_institute_id_branch_id_idx" ON "front_office_sso_sessions"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_user_dynamic_roles_institute_id_branch_id_idx" ON "front_office_user_dynamic_roles"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_visitor_logs_institute_id_branch_id_idx" ON "front_office_visitor_logs"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "front_office_visitors_institute_id_branch_id_idx" ON "front_office_visitors"("institute_id", "branch_id");
