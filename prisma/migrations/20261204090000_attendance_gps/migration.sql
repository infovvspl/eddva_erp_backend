-- ERP_GPS_ATTENDANCE: a new value for the attendance source and two NEW tables. Expand-only: nothing existing is changed.
ALTER TYPE "AttendanceSource" ADD VALUE IF NOT EXISTS 'gps';

CREATE TABLE "attendance_gps_sites" (
    "branch_id" INTEGER NOT NULL,
    "institute_id" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "radius_m" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attendance_gps_sites_pkey" PRIMARY KEY ("branch_id")
);

CREATE TABLE "attendance_gps_checkins" (
    "checkin_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "user_ref" TEXT NOT NULL,
    "person_name" TEXT NOT NULL,
    "person_type" "AttendancePersonType" NOT NULL,
    "student_id" INTEGER,
    "employee_id" INTEGER,
    "branch_id" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "status" TEXT NOT NULL,
    "check_in_at" TIMESTAMP(3) NOT NULL,
    "in_latitude" DOUBLE PRECISION NOT NULL,
    "in_longitude" DOUBLE PRECISION NOT NULL,
    "in_accuracy_m" INTEGER NOT NULL,
    "in_distance_m" INTEGER NOT NULL,
    "in_recorded" BOOLEAN NOT NULL DEFAULT false,
    "check_out_at" TIMESTAMP(3),
    "out_latitude" DOUBLE PRECISION,
    "out_longitude" DOUBLE PRECISION,
    "out_accuracy_m" INTEGER,
    "out_distance_m" INTEGER,
    "out_recorded" BOOLEAN NOT NULL DEFAULT false,
    "decided_by" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attendance_gps_checkins_pkey" PRIMARY KEY ("checkin_id")
);

CREATE UNIQUE INDEX "attendance_gps_checkins_institute_id_user_ref_day_key" ON "attendance_gps_checkins"("institute_id", "user_ref", "day");
CREATE INDEX "attendance_gps_checkins_institute_id_branch_id_day_idx" ON "attendance_gps_checkins"("institute_id", "branch_id", "day");
CREATE INDEX "attendance_gps_sites_institute_id_idx" ON "attendance_gps_sites"("institute_id");
