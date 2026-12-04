-- Front office call log, staff daily reports and tasks: three NEW tables. Expand-only: nothing existing is touched.
CREATE TABLE "front_office_call_logs" (
    "call_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "branch_id" TEXT,
    "direction" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL,
    "contact_phone" TEXT NOT NULL,
    "purpose" TEXT,
    "notes" TEXT,
    "call_at" TIMESTAMP(3) NOT NULL,
    "duration_seconds" INTEGER,
    "follow_up_on" DATE,
    "logged_by_name" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "front_office_call_logs_pkey" PRIMARY KEY ("call_id")
);
CREATE INDEX "front_office_call_logs_institute_id_call_at_idx" ON "front_office_call_logs"("institute_id", "call_at");
CREATE INDEX "front_office_call_logs_institute_id_branch_id_idx" ON "front_office_call_logs"("institute_id", "branch_id");

CREATE TABLE "staff_daily_reports" (
    "report_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "staff_id" INTEGER NOT NULL,
    "report_date" DATE NOT NULL,
    "summary" TEXT NOT NULL,
    "blockers" TEXT,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_by" INTEGER,
    "reviewed_at" TIMESTAMP(3),
    "review_comment" TEXT,

    CONSTRAINT "staff_daily_reports_pkey" PRIMARY KEY ("report_id")
);
CREATE UNIQUE INDEX "staff_daily_reports_institute_id_staff_id_report_date_key" ON "staff_daily_reports"("institute_id", "staff_id", "report_date");

CREATE TABLE "staff_tasks" (
    "task_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "assigned_to" INTEGER NOT NULL,
    "assigned_by" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "details" TEXT,
    "due_date" DATE,
    "status" TEXT NOT NULL DEFAULT 'open',
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "staff_tasks_pkey" PRIMARY KEY ("task_id")
);
CREATE INDEX "staff_tasks_institute_id_assigned_to_status_idx" ON "staff_tasks"("institute_id", "assigned_to", "status");
CREATE INDEX "staff_tasks_institute_id_assigned_by_idx" ON "staff_tasks"("institute_id", "assigned_by");
