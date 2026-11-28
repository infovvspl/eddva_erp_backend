-- CreateEnum
CREATE TYPE "AttendanceDayStatus" AS ENUM ('present', 'absent', 'half_day', 'leave', 'holiday', 'week_off');

-- CreateEnum
CREATE TYPE "AttendanceSource" AS ENUM ('manual', 'biometric', 'qr', 'system', 'correction');

-- CreateEnum
CREATE TYPE "AttendanceApprovalStatus" AS ENUM ('pending', 'approved', 'rejected');

-- CreateEnum
CREATE TYPE "AttendancePersonType" AS ENUM ('student', 'employee');

-- CreateEnum
CREATE TYPE "AttendanceEmployeeType" AS ENUM ('teacher', 'employee');

-- CreateEnum
CREATE TYPE "AttendanceRosterStatus" AS ENUM ('active', 'inactive');

-- CreateEnum
CREATE TYPE "AttendanceLeaveStatus" AS ENUM ('pending', 'approved', 'rejected', 'cancelled');

-- CreateEnum
CREATE TYPE "AttendanceCorrectionStatus" AS ENUM ('pending', 'approved', 'rejected');

-- CreateEnum
CREATE TYPE "AttendanceHolidayScope" AS ENUM ('all', 'students', 'staff');

-- CreateEnum
CREATE TYPE "AttendancePunchDirection" AS ENUM ('in', 'out', 'auto');

-- CreateEnum
CREATE TYPE "AttendanceNotificationStatus" AS ENUM ('queued', 'sent', 'failed');

-- CreateTable
CREATE TABLE "attendance_dynamic_roles" (
    "role_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "permissions" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_dynamic_roles_pkey" PRIMARY KEY ("role_id")
);

-- CreateTable
CREATE TABLE "attendance_user_dynamic_roles" (
    "id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "eddva_user_id" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "user_email" TEXT,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "role_id" INTEGER NOT NULL,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_user_dynamic_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_sso_sessions" (
    "session_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "eddva_user_id" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "user_email" TEXT,
    "user_role" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_sso_sessions_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "attendance_permissions_catalog" (
    "permission_id" SERIAL NOT NULL,
    "key" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_permissions_catalog_pkey" PRIMARY KEY ("permission_id")
);

-- CreateTable
CREATE TABLE "attendance_notifications" (
    "notification_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" INTEGER NOT NULL,
    "event_type" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'in_app',
    "recipient" TEXT,
    "message" TEXT,
    "status" "AttendanceNotificationStatus" NOT NULL DEFAULT 'queued',
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_notifications_pkey" PRIMARY KEY ("notification_id")
);

-- CreateTable
CREATE TABLE "attendance_settings" (
    "setting_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "student_start_time" TEXT NOT NULL DEFAULT '09:00',
    "student_end_time" TEXT NOT NULL DEFAULT '15:00',
    "student_late_grace_minutes" INTEGER NOT NULL DEFAULT 15,
    "student_early_grace_minutes" INTEGER NOT NULL DEFAULT 15,
    "student_full_day_min_minutes" INTEGER NOT NULL DEFAULT 300,
    "student_half_day_min_minutes" INTEGER NOT NULL DEFAULT 150,
    "require_approval" BOOLEAN NOT NULL DEFAULT false,
    "auto_mark_absent" BOOLEAN NOT NULL DEFAULT false,
    "low_attendance_threshold" DECIMAL(5,2) NOT NULL DEFAULT 75,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_settings_pkey" PRIMARY KEY ("setting_id")
);

-- CreateTable
CREATE TABLE "attendance_branches" (
    "branch_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "address" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_branches_pkey" PRIMARY KEY ("branch_id")
);

-- CreateTable
CREATE TABLE "attendance_classes" (
    "class_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "branch_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "academic_year" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_classes_pkey" PRIMARY KEY ("class_id")
);

-- CreateTable
CREATE TABLE "attendance_sections" (
    "section_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "class_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_sections_pkey" PRIMARY KEY ("section_id")
);

-- CreateTable
CREATE TABLE "attendance_subjects" (
    "subject_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_subjects_pkey" PRIMARY KEY ("subject_id")
);

-- CreateTable
CREATE TABLE "attendance_students" (
    "student_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "section_id" INTEGER NOT NULL,
    "student_ref" TEXT,
    "admission_no" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "roll_no" TEXT,
    "gender" TEXT,
    "guardian_name" TEXT,
    "guardian_phone" TEXT,
    "biometric_id" TEXT,
    "qr_token" TEXT NOT NULL,
    "status" "AttendanceRosterStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_students_pkey" PRIMARY KEY ("student_id")
);

-- CreateTable
CREATE TABLE "attendance_employees" (
    "employee_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "branch_id" INTEGER NOT NULL,
    "employee_code" TEXT NOT NULL,
    "employee_type" "AttendanceEmployeeType" NOT NULL DEFAULT 'employee',
    "name" TEXT NOT NULL,
    "department" TEXT,
    "designation" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "staff_ref" TEXT,
    "biometric_id" TEXT,
    "status" "AttendanceRosterStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_employees_pkey" PRIMARY KEY ("employee_id")
);

-- CreateTable
CREATE TABLE "attendance_shifts" (
    "shift_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "start_time" TEXT NOT NULL,
    "end_time" TEXT NOT NULL,
    "late_grace_minutes" INTEGER NOT NULL DEFAULT 10,
    "early_grace_minutes" INTEGER NOT NULL DEFAULT 10,
    "full_day_min_minutes" INTEGER NOT NULL DEFAULT 420,
    "half_day_min_minutes" INTEGER NOT NULL DEFAULT 210,
    "overtime_after_minutes" INTEGER NOT NULL DEFAULT 30,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_shifts_pkey" PRIMARY KEY ("shift_id")
);

-- CreateTable
CREATE TABLE "attendance_shift_assignments" (
    "assignment_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "shift_id" INTEGER NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_shift_assignments_pkey" PRIMARY KEY ("assignment_id")
);

-- CreateTable
CREATE TABLE "attendance_working_days" (
    "id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "day_of_week" INTEGER NOT NULL,
    "is_working" BOOLEAN NOT NULL DEFAULT true,
    "half_day" BOOLEAN NOT NULL DEFAULT false,
    "off_weeks" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_working_days_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attendance_holidays" (
    "holiday_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "holiday_date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "scope" "AttendanceHolidayScope" NOT NULL DEFAULT 'all',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_holidays_pkey" PRIMARY KEY ("holiday_id")
);

-- CreateTable
CREATE TABLE "attendance_student_records" (
    "record_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "student_id" INTEGER NOT NULL,
    "section_id" INTEGER NOT NULL,
    "subject_id" INTEGER,
    "subject_key" INTEGER NOT NULL DEFAULT 0,
    "attendance_date" DATE NOT NULL,
    "status" "AttendanceDayStatus" NOT NULL,
    "check_in_at" TIMESTAMP(3),
    "check_out_at" TIMESTAMP(3),
    "worked_minutes" INTEGER,
    "late_minutes" INTEGER NOT NULL DEFAULT 0,
    "early_departure_minutes" INTEGER NOT NULL DEFAULT 0,
    "source" "AttendanceSource" NOT NULL DEFAULT 'manual',
    "approval_status" "AttendanceApprovalStatus" NOT NULL DEFAULT 'approved',
    "remarks" TEXT,
    "marked_by" TEXT,
    "approved_by" TEXT,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_student_records_pkey" PRIMARY KEY ("record_id")
);

-- CreateTable
CREATE TABLE "attendance_staff_records" (
    "record_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "employee_id" INTEGER NOT NULL,
    "shift_id" INTEGER,
    "attendance_date" DATE NOT NULL,
    "status" "AttendanceDayStatus" NOT NULL,
    "check_in_at" TIMESTAMP(3),
    "check_out_at" TIMESTAMP(3),
    "worked_minutes" INTEGER,
    "late_minutes" INTEGER NOT NULL DEFAULT 0,
    "early_departure_minutes" INTEGER NOT NULL DEFAULT 0,
    "overtime_minutes" INTEGER NOT NULL DEFAULT 0,
    "source" "AttendanceSource" NOT NULL DEFAULT 'manual',
    "approval_status" "AttendanceApprovalStatus" NOT NULL DEFAULT 'approved',
    "remarks" TEXT,
    "marked_by" TEXT,
    "approved_by" TEXT,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_staff_records_pkey" PRIMARY KEY ("record_id")
);

-- CreateTable
CREATE TABLE "attendance_leaves" (
    "leave_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "person_type" "AttendancePersonType" NOT NULL,
    "student_id" INTEGER,
    "employee_id" INTEGER,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    "reason" TEXT,
    "status" "AttendanceLeaveStatus" NOT NULL DEFAULT 'pending',
    "applied_by" TEXT,
    "decided_by" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_leaves_pkey" PRIMARY KEY ("leave_id")
);

-- CreateTable
CREATE TABLE "attendance_corrections" (
    "correction_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "person_type" "AttendancePersonType" NOT NULL,
    "student_id" INTEGER,
    "employee_id" INTEGER,
    "attendance_date" DATE NOT NULL,
    "subject_key" INTEGER NOT NULL DEFAULT 0,
    "requested_status" "AttendanceDayStatus" NOT NULL,
    "requested_check_in" TIMESTAMP(3),
    "requested_check_out" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "status" "AttendanceCorrectionStatus" NOT NULL DEFAULT 'pending',
    "requested_by" TEXT,
    "decided_by" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "applied_record_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_corrections_pkey" PRIMARY KEY ("correction_id")
);

-- CreateTable
CREATE TABLE "attendance_biometric_devices" (
    "device_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "branch_id" INTEGER,
    "name" TEXT NOT NULL,
    "serial_number" TEXT NOT NULL,
    "location" TEXT,
    "key_hash" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_seen_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_biometric_devices_pkey" PRIMARY KEY ("device_id")
);

-- CreateTable
CREATE TABLE "attendance_biometric_punches" (
    "punch_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "device_id" INTEGER NOT NULL,
    "biometric_id" TEXT NOT NULL,
    "punched_at" TIMESTAMP(3) NOT NULL,
    "direction" "AttendancePunchDirection" NOT NULL DEFAULT 'auto',
    "person_type" "AttendancePersonType",
    "student_id" INTEGER,
    "employee_id" INTEGER,
    "processed" BOOLEAN NOT NULL DEFAULT false,
    "process_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_biometric_punches_pkey" PRIMARY KEY ("punch_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "attendance_dynamic_roles_institute_id_name_key" ON "attendance_dynamic_roles"("institute_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_user_dynamic_roles_institute_id_eddva_user_id_key" ON "attendance_user_dynamic_roles"("institute_id", "eddva_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_user_dynamic_roles_institute_id_username_key" ON "attendance_user_dynamic_roles"("institute_id", "username");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_sso_sessions_token_hash_key" ON "attendance_sso_sessions"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_permissions_catalog_key_key" ON "attendance_permissions_catalog"("key");

-- CreateIndex
CREATE INDEX "attendance_notifications_institute_id_event_type_idx" ON "attendance_notifications"("institute_id", "event_type");

-- CreateIndex
CREATE INDEX "attendance_notifications_entity_type_entity_id_idx" ON "attendance_notifications"("entity_type", "entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_settings_institute_id_key" ON "attendance_settings"("institute_id");

-- CreateIndex
CREATE INDEX "attendance_branches_institute_id_idx" ON "attendance_branches"("institute_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_branches_institute_id_code_key" ON "attendance_branches"("institute_id", "code");

-- CreateIndex
CREATE INDEX "attendance_classes_institute_id_academic_year_idx" ON "attendance_classes"("institute_id", "academic_year");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_classes_institute_id_branch_id_name_academic_yea_key" ON "attendance_classes"("institute_id", "branch_id", "name", "academic_year");

-- CreateIndex
CREATE INDEX "attendance_sections_institute_id_idx" ON "attendance_sections"("institute_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_sections_class_id_name_key" ON "attendance_sections"("class_id", "name");

-- CreateIndex
CREATE INDEX "attendance_subjects_institute_id_idx" ON "attendance_subjects"("institute_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_subjects_institute_id_code_key" ON "attendance_subjects"("institute_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_students_qr_token_key" ON "attendance_students"("qr_token");

-- CreateIndex
CREATE INDEX "attendance_students_institute_id_section_id_idx" ON "attendance_students"("institute_id", "section_id");

-- CreateIndex
CREATE INDEX "attendance_students_institute_id_name_idx" ON "attendance_students"("institute_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_students_institute_id_admission_no_key" ON "attendance_students"("institute_id", "admission_no");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_students_institute_id_biometric_id_key" ON "attendance_students"("institute_id", "biometric_id");

-- CreateIndex
CREATE INDEX "attendance_employees_institute_id_branch_id_idx" ON "attendance_employees"("institute_id", "branch_id");

-- CreateIndex
CREATE INDEX "attendance_employees_institute_id_employee_type_idx" ON "attendance_employees"("institute_id", "employee_type");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_employees_institute_id_employee_code_key" ON "attendance_employees"("institute_id", "employee_code");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_employees_institute_id_biometric_id_key" ON "attendance_employees"("institute_id", "biometric_id");

-- CreateIndex
CREATE INDEX "attendance_shifts_institute_id_idx" ON "attendance_shifts"("institute_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_shifts_institute_id_name_key" ON "attendance_shifts"("institute_id", "name");

-- CreateIndex
CREATE INDEX "attendance_shift_assignments_employee_id_effective_from_idx" ON "attendance_shift_assignments"("employee_id", "effective_from");

-- CreateIndex
CREATE INDEX "attendance_shift_assignments_institute_id_idx" ON "attendance_shift_assignments"("institute_id");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_working_days_institute_id_day_of_week_key" ON "attendance_working_days"("institute_id", "day_of_week");

-- CreateIndex
CREATE INDEX "attendance_holidays_institute_id_holiday_date_idx" ON "attendance_holidays"("institute_id", "holiday_date");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_holidays_institute_id_holiday_date_scope_key" ON "attendance_holidays"("institute_id", "holiday_date", "scope");

-- CreateIndex
CREATE INDEX "attendance_student_records_institute_id_attendance_date_idx" ON "attendance_student_records"("institute_id", "attendance_date");

-- CreateIndex
CREATE INDEX "attendance_student_records_section_id_attendance_date_idx" ON "attendance_student_records"("section_id", "attendance_date");

-- CreateIndex
CREATE INDEX "attendance_student_records_institute_id_approval_status_idx" ON "attendance_student_records"("institute_id", "approval_status");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_student_records_student_id_attendance_date_subje_key" ON "attendance_student_records"("student_id", "attendance_date", "subject_key");

-- CreateIndex
CREATE INDEX "attendance_staff_records_institute_id_attendance_date_idx" ON "attendance_staff_records"("institute_id", "attendance_date");

-- CreateIndex
CREATE INDEX "attendance_staff_records_institute_id_approval_status_idx" ON "attendance_staff_records"("institute_id", "approval_status");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_staff_records_employee_id_attendance_date_key" ON "attendance_staff_records"("employee_id", "attendance_date");

-- CreateIndex
CREATE INDEX "attendance_leaves_institute_id_status_idx" ON "attendance_leaves"("institute_id", "status");

-- CreateIndex
CREATE INDEX "attendance_leaves_student_id_from_date_idx" ON "attendance_leaves"("student_id", "from_date");

-- CreateIndex
CREATE INDEX "attendance_leaves_employee_id_from_date_idx" ON "attendance_leaves"("employee_id", "from_date");

-- CreateIndex
CREATE INDEX "attendance_corrections_institute_id_status_idx" ON "attendance_corrections"("institute_id", "status");

-- CreateIndex
CREATE INDEX "attendance_corrections_student_id_attendance_date_idx" ON "attendance_corrections"("student_id", "attendance_date");

-- CreateIndex
CREATE INDEX "attendance_corrections_employee_id_attendance_date_idx" ON "attendance_corrections"("employee_id", "attendance_date");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_biometric_devices_serial_number_key" ON "attendance_biometric_devices"("serial_number");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_biometric_devices_key_hash_key" ON "attendance_biometric_devices"("key_hash");

-- CreateIndex
CREATE INDEX "attendance_biometric_devices_institute_id_idx" ON "attendance_biometric_devices"("institute_id");

-- CreateIndex
CREATE INDEX "attendance_biometric_punches_institute_id_processed_idx" ON "attendance_biometric_punches"("institute_id", "processed");

-- CreateIndex
CREATE INDEX "attendance_biometric_punches_institute_id_punched_at_idx" ON "attendance_biometric_punches"("institute_id", "punched_at");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_biometric_punches_device_id_biometric_id_punched_key" ON "attendance_biometric_punches"("device_id", "biometric_id", "punched_at");

-- AddForeignKey
ALTER TABLE "attendance_user_dynamic_roles" ADD CONSTRAINT "attendance_user_dynamic_roles_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "attendance_dynamic_roles"("role_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_classes" ADD CONSTRAINT "attendance_classes_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "attendance_branches"("branch_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sections" ADD CONSTRAINT "attendance_sections_class_id_fkey" FOREIGN KEY ("class_id") REFERENCES "attendance_classes"("class_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_students" ADD CONSTRAINT "attendance_students_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "attendance_sections"("section_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_employees" ADD CONSTRAINT "attendance_employees_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "attendance_branches"("branch_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_shift_assignments" ADD CONSTRAINT "attendance_shift_assignments_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("employee_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_shift_assignments" ADD CONSTRAINT "attendance_shift_assignments_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "attendance_shifts"("shift_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_student_records" ADD CONSTRAINT "attendance_student_records_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "attendance_students"("student_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_student_records" ADD CONSTRAINT "attendance_student_records_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "attendance_sections"("section_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_student_records" ADD CONSTRAINT "attendance_student_records_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "attendance_subjects"("subject_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_staff_records" ADD CONSTRAINT "attendance_staff_records_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("employee_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_staff_records" ADD CONSTRAINT "attendance_staff_records_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "attendance_shifts"("shift_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_leaves" ADD CONSTRAINT "attendance_leaves_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "attendance_students"("student_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_leaves" ADD CONSTRAINT "attendance_leaves_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("employee_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "attendance_students"("student_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("employee_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_biometric_devices" ADD CONSTRAINT "attendance_biometric_devices_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "attendance_branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_biometric_punches" ADD CONSTRAINT "attendance_biometric_punches_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "attendance_biometric_devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_biometric_punches" ADD CONSTRAINT "attendance_biometric_punches_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "attendance_students"("student_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_biometric_punches" ADD CONSTRAINT "attendance_biometric_punches_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "attendance_employees"("employee_id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Integrity rules Prisma cannot express.
ALTER TABLE "attendance_leaves" ADD CONSTRAINT "attendance_leaves_person_chk" CHECK (
  ("person_type" = 'student' AND "student_id" IS NOT NULL AND "employee_id" IS NULL) OR
  ("person_type" = 'employee' AND "employee_id" IS NOT NULL AND "student_id" IS NULL)
);
ALTER TABLE "attendance_leaves" ADD CONSTRAINT "attendance_leaves_dates_chk" CHECK ("to_date" >= "from_date");

ALTER TABLE "attendance_corrections" ADD CONSTRAINT "attendance_corrections_person_chk" CHECK (
  ("person_type" = 'student' AND "student_id" IS NOT NULL AND "employee_id" IS NULL) OR
  ("person_type" = 'employee' AND "employee_id" IS NOT NULL AND "student_id" IS NULL)
);

ALTER TABLE "attendance_working_days" ADD CONSTRAINT "attendance_working_days_dow_chk" CHECK ("day_of_week" BETWEEN 0 AND 6);
ALTER TABLE "attendance_shift_assignments" ADD CONSTRAINT "attendance_shift_assignments_dates_chk" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from");
ALTER TABLE "attendance_student_records" ADD CONSTRAINT "attendance_student_records_minutes_chk" CHECK ("late_minutes" >= 0 AND "early_departure_minutes" >= 0);
ALTER TABLE "attendance_staff_records" ADD CONSTRAINT "attendance_staff_records_minutes_chk" CHECK ("late_minutes" >= 0 AND "early_departure_minutes" >= 0 AND "overtime_minutes" >= 0);
