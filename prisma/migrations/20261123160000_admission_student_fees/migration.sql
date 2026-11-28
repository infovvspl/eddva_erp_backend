-- Admission → Student Fee Management

-- CreateEnum
CREATE TYPE "StudentFeeCategoryType" AS ENUM ('tuition', 'admission', 'examination', 'transportation', 'hostel', 'library', 'activity', 'miscellaneous');

-- CreateEnum
CREATE TYPE "StudentFeeScope" AS ENUM ('branch', 'class', 'student');

-- CreateEnum
CREATE TYPE "StudentFeeChargeStatus" AS ENUM ('open', 'cancelled');

-- CreateEnum
CREATE TYPE "StudentFeeAdjustmentType" AS ENUM ('concession', 'scholarship', 'late_fee', 'adjustment');

-- CreateEnum
CREATE TYPE "StudentFeeConcessionKind" AS ENUM ('concession', 'scholarship');

-- CreateEnum
CREATE TYPE "StudentFeeConcessionMode" AS ENUM ('percent', 'amount');

-- CreateEnum
CREATE TYPE "StudentFeeApprovalStatus" AS ENUM ('pending', 'approved', 'rejected', 'revoked');

-- CreateEnum
CREATE TYPE "StudentFeeLateType" AS ENUM ('flat', 'per_day', 'percent');

-- CreateEnum
CREATE TYPE "StudentFeePayMode" AS ENUM ('cash', 'upi', 'credit_card', 'debit_card', 'net_banking', 'cheque', 'bank_transfer', 'online');

-- CreateEnum
CREATE TYPE "StudentFeeChannel" AS ENUM ('offline', 'online');

-- CreateEnum
CREATE TYPE "StudentFeeRefundStatus" AS ENUM ('requested', 'processed', 'rejected');

-- CreateEnum
CREATE TYPE "StudentFeeOrderStatus" AS ENUM ('created', 'paid', 'failed');

-- AlterTable
ALTER TABLE "admission_programs" ADD COLUMN     "branch_id" INTEGER;

-- CreateTable
CREATE TABLE "admission_branches" (
    "branch_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "address" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admission_branches_pkey" PRIMARY KEY ("branch_id")
);

-- CreateTable
CREATE TABLE "student_fee_categories" (
    "category_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" "StudentFeeCategoryType" NOT NULL DEFAULT 'tuition',
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_fee_categories_pkey" PRIMARY KEY ("category_id")
);

-- CreateTable
CREATE TABLE "student_fee_installment_plans" (
    "plan_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "session_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_fee_installment_plans_pkey" PRIMARY KEY ("plan_id")
);

-- CreateTable
CREATE TABLE "student_fee_installment_items" (
    "item_id" SERIAL NOT NULL,
    "plan_id" INTEGER NOT NULL,
    "installment_no" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "percentage" DECIMAL(5,2) NOT NULL,
    "due_date" DATE NOT NULL,

    CONSTRAINT "student_fee_installment_items_pkey" PRIMARY KEY ("item_id")
);

-- CreateTable
CREATE TABLE "student_fee_structures" (
    "structure_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "session_id" INTEGER NOT NULL,
    "scope" "StudentFeeScope" NOT NULL,
    "scope_key" TEXT NOT NULL,
    "branch_id" INTEGER,
    "program_id" INTEGER,
    "confirmation_id" INTEGER,
    "category_id" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "due_date" DATE NOT NULL,
    "installment_plan_id" INTEGER,
    "notes" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_fee_structures_pkey" PRIMARY KEY ("structure_id")
);

-- CreateTable
CREATE TABLE "student_fee_charges" (
    "charge_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "confirmation_id" INTEGER NOT NULL,
    "session_id" INTEGER NOT NULL,
    "category_id" INTEGER NOT NULL,
    "structure_id" INTEGER,
    "source_key" TEXT NOT NULL,
    "installment_no" INTEGER NOT NULL DEFAULT 0,
    "label" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "due_date" DATE NOT NULL,
    "status" "StudentFeeChargeStatus" NOT NULL DEFAULT 'open',
    "late_fee_waived" BOOLEAN NOT NULL DEFAULT false,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_fee_charges_pkey" PRIMARY KEY ("charge_id")
);

-- CreateTable
CREATE TABLE "student_fee_adjustments" (
    "adjustment_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "confirmation_id" INTEGER NOT NULL,
    "charge_id" INTEGER NOT NULL,
    "type" "StudentFeeAdjustmentType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT,
    "concession_id" INTEGER,
    "voided_at" TIMESTAMP(3),
    "voided_by" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_fee_adjustments_pkey" PRIMARY KEY ("adjustment_id")
);

-- CreateTable
CREATE TABLE "student_fee_concessions" (
    "concession_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "confirmation_id" INTEGER NOT NULL,
    "session_id" INTEGER NOT NULL,
    "kind" "StudentFeeConcessionKind" NOT NULL,
    "name" TEXT NOT NULL,
    "category_id" INTEGER,
    "mode" "StudentFeeConcessionMode" NOT NULL,
    "value" DECIMAL(12,2) NOT NULL,
    "reason" TEXT,
    "status" "StudentFeeApprovalStatus" NOT NULL DEFAULT 'pending',
    "requested_by" TEXT,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_fee_concessions_pkey" PRIMARY KEY ("concession_id")
);

-- CreateTable
CREATE TABLE "student_fee_payments" (
    "payment_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "confirmation_id" INTEGER NOT NULL,
    "receipt_number" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "unallocated_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "payment_date" DATE NOT NULL,
    "mode" "StudentFeePayMode" NOT NULL,
    "channel" "StudentFeeChannel" NOT NULL DEFAULT 'offline',
    "transaction_ref" TEXT,
    "gateway_order_id" TEXT,
    "gateway_payment_id" TEXT,
    "idempotency_key" TEXT,
    "remarks" TEXT,
    "collected_by" TEXT,
    "collected_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_fee_payments_pkey" PRIMARY KEY ("payment_id")
);

-- CreateTable
CREATE TABLE "student_fee_allocations" (
    "allocation_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "charge_id" INTEGER NOT NULL,
    "payment_id" INTEGER,
    "refund_id" INTEGER,
    "amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_fee_allocations_pkey" PRIMARY KEY ("allocation_id")
);

-- CreateTable
CREATE TABLE "student_fee_refunds" (
    "refund_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "confirmation_id" INTEGER NOT NULL,
    "payment_id" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "mode" "StudentFeePayMode" NOT NULL,
    "status" "StudentFeeRefundStatus" NOT NULL DEFAULT 'requested',
    "refund_number" TEXT,
    "transaction_ref" TEXT,
    "requested_by" TEXT,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_fee_refunds_pkey" PRIMARY KEY ("refund_id")
);

-- CreateTable
CREATE TABLE "student_fee_online_orders" (
    "order_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "confirmation_id" INTEGER NOT NULL,
    "gateway_order_id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "plan" JSONB NOT NULL,
    "status" "StudentFeeOrderStatus" NOT NULL DEFAULT 'created',
    "payment_id" INTEGER,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paid_at" TIMESTAMP(3),

    CONSTRAINT "student_fee_online_orders_pkey" PRIMARY KEY ("order_id")
);

-- CreateTable
CREATE TABLE "student_fee_settings" (
    "institute_id" TEXT NOT NULL,
    "late_fee_enabled" BOOLEAN NOT NULL DEFAULT false,
    "late_fee_type" "StudentFeeLateType" NOT NULL DEFAULT 'flat',
    "late_fee_value" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "late_fee_grace_days" INTEGER NOT NULL DEFAULT 0,
    "late_fee_cap" DECIMAL(12,2),
    "allow_partial_payment" BOOLEAN NOT NULL DEFAULT true,
    "allow_online_payment" BOOLEAN NOT NULL DEFAULT true,
    "min_online_amount" DECIMAL(12,2) NOT NULL DEFAULT 1,
    "reminder_days_before" INTEGER[] DEFAULT ARRAY[7, 1]::INTEGER[],
    "overdue_reminder_every" INTEGER NOT NULL DEFAULT 7,
    "receipt_header" TEXT,
    "receipt_footer" TEXT,
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_fee_settings_pkey" PRIMARY KEY ("institute_id")
);

-- CreateTable
CREATE TABLE "student_fee_reminder_logs" (
    "reminder_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "charge_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "sent_on" DATE NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "student_fee_reminder_logs_pkey" PRIMARY KEY ("reminder_id")
);

-- CreateTable
CREATE TABLE "admission_parent_accounts" (
    "parent_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "password_hash" TEXT NOT NULL,
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMP(3),
    "last_login_at" TIMESTAMP(3),
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admission_parent_accounts_pkey" PRIMARY KEY ("parent_id")
);

-- CreateTable
CREATE TABLE "admission_parent_students" (
    "id" SERIAL NOT NULL,
    "parent_id" INTEGER NOT NULL,
    "confirmation_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admission_parent_students_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "admission_branches_institute_id_is_active_idx" ON "admission_branches"("institute_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "admission_branches_institute_id_name_key" ON "admission_branches"("institute_id", "name");

-- CreateIndex
CREATE INDEX "student_fee_categories_institute_id_type_idx" ON "student_fee_categories"("institute_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_categories_institute_id_code_key" ON "student_fee_categories"("institute_id", "code");

-- CreateIndex
CREATE INDEX "student_fee_installment_plans_institute_id_session_id_idx" ON "student_fee_installment_plans"("institute_id", "session_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_installment_plans_institute_id_session_id_name_key" ON "student_fee_installment_plans"("institute_id", "session_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_installment_items_plan_id_installment_no_key" ON "student_fee_installment_items"("plan_id", "installment_no");

-- CreateIndex
CREATE INDEX "student_fee_structures_institute_id_session_id_is_active_idx" ON "student_fee_structures"("institute_id", "session_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_structures_institute_id_session_id_scope_key_ca_key" ON "student_fee_structures"("institute_id", "session_id", "scope_key", "category_id");

-- CreateIndex
CREATE INDEX "student_fee_charges_institute_id_due_date_idx" ON "student_fee_charges"("institute_id", "due_date");

-- CreateIndex
CREATE INDEX "student_fee_charges_institute_id_session_id_status_idx" ON "student_fee_charges"("institute_id", "session_id", "status");

-- CreateIndex
CREATE INDEX "student_fee_charges_confirmation_id_idx" ON "student_fee_charges"("confirmation_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_charges_confirmation_id_session_id_source_key_key" ON "student_fee_charges"("confirmation_id", "session_id", "source_key");

-- CreateIndex
CREATE INDEX "student_fee_adjustments_charge_id_idx" ON "student_fee_adjustments"("charge_id");

-- CreateIndex
CREATE INDEX "student_fee_adjustments_institute_id_type_idx" ON "student_fee_adjustments"("institute_id", "type");

-- CreateIndex
CREATE INDEX "student_fee_adjustments_concession_id_idx" ON "student_fee_adjustments"("concession_id");

-- CreateIndex
CREATE INDEX "student_fee_concessions_institute_id_status_idx" ON "student_fee_concessions"("institute_id", "status");

-- CreateIndex
CREATE INDEX "student_fee_concessions_confirmation_id_session_id_idx" ON "student_fee_concessions"("confirmation_id", "session_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_payments_receipt_number_key" ON "student_fee_payments"("receipt_number");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_payments_gateway_payment_id_key" ON "student_fee_payments"("gateway_payment_id");

-- CreateIndex
CREATE INDEX "student_fee_payments_institute_id_payment_date_idx" ON "student_fee_payments"("institute_id", "payment_date");

-- CreateIndex
CREATE INDEX "student_fee_payments_confirmation_id_idx" ON "student_fee_payments"("confirmation_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_payments_confirmation_id_idempotency_key_key" ON "student_fee_payments"("confirmation_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "student_fee_allocations_charge_id_idx" ON "student_fee_allocations"("charge_id");

-- CreateIndex
CREATE INDEX "student_fee_allocations_payment_id_idx" ON "student_fee_allocations"("payment_id");

-- CreateIndex
CREATE INDEX "student_fee_allocations_refund_id_idx" ON "student_fee_allocations"("refund_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_refunds_refund_number_key" ON "student_fee_refunds"("refund_number");

-- CreateIndex
CREATE INDEX "student_fee_refunds_institute_id_status_idx" ON "student_fee_refunds"("institute_id", "status");

-- CreateIndex
CREATE INDEX "student_fee_refunds_payment_id_idx" ON "student_fee_refunds"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_online_orders_gateway_order_id_key" ON "student_fee_online_orders"("gateway_order_id");

-- CreateIndex
CREATE INDEX "student_fee_online_orders_confirmation_id_status_idx" ON "student_fee_online_orders"("confirmation_id", "status");

-- CreateIndex
CREATE INDEX "student_fee_reminder_logs_institute_id_sent_on_idx" ON "student_fee_reminder_logs"("institute_id", "sent_on");

-- CreateIndex
CREATE UNIQUE INDEX "student_fee_reminder_logs_charge_id_kind_key" ON "student_fee_reminder_logs"("charge_id", "kind");

-- CreateIndex
CREATE INDEX "admission_parent_accounts_institute_id_is_active_idx" ON "admission_parent_accounts"("institute_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "admission_parent_accounts_institute_id_username_key" ON "admission_parent_accounts"("institute_id", "username");

-- CreateIndex
CREATE INDEX "admission_parent_students_confirmation_id_idx" ON "admission_parent_students"("confirmation_id");

-- CreateIndex
CREATE UNIQUE INDEX "admission_parent_students_parent_id_confirmation_id_key" ON "admission_parent_students"("parent_id", "confirmation_id");

-- AddForeignKey
ALTER TABLE "admission_programs" ADD CONSTRAINT "admission_programs_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "admission_branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_installment_plans" ADD CONSTRAINT "student_fee_installment_plans_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "admission_academic_sessions"("session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_installment_items" ADD CONSTRAINT "student_fee_installment_items_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "student_fee_installment_plans"("plan_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_structures" ADD CONSTRAINT "student_fee_structures_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "admission_academic_sessions"("session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_structures" ADD CONSTRAINT "student_fee_structures_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "admission_branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_structures" ADD CONSTRAINT "student_fee_structures_program_id_fkey" FOREIGN KEY ("program_id") REFERENCES "admission_programs"("program_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_structures" ADD CONSTRAINT "student_fee_structures_confirmation_id_fkey" FOREIGN KEY ("confirmation_id") REFERENCES "admission_confirmations"("confirmation_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_structures" ADD CONSTRAINT "student_fee_structures_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "student_fee_categories"("category_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_structures" ADD CONSTRAINT "student_fee_structures_installment_plan_id_fkey" FOREIGN KEY ("installment_plan_id") REFERENCES "student_fee_installment_plans"("plan_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_charges" ADD CONSTRAINT "student_fee_charges_confirmation_id_fkey" FOREIGN KEY ("confirmation_id") REFERENCES "admission_confirmations"("confirmation_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_charges" ADD CONSTRAINT "student_fee_charges_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "admission_academic_sessions"("session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_charges" ADD CONSTRAINT "student_fee_charges_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "student_fee_categories"("category_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_charges" ADD CONSTRAINT "student_fee_charges_structure_id_fkey" FOREIGN KEY ("structure_id") REFERENCES "student_fee_structures"("structure_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_adjustments" ADD CONSTRAINT "student_fee_adjustments_charge_id_fkey" FOREIGN KEY ("charge_id") REFERENCES "student_fee_charges"("charge_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_adjustments" ADD CONSTRAINT "student_fee_adjustments_concession_id_fkey" FOREIGN KEY ("concession_id") REFERENCES "student_fee_concessions"("concession_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_concessions" ADD CONSTRAINT "student_fee_concessions_confirmation_id_fkey" FOREIGN KEY ("confirmation_id") REFERENCES "admission_confirmations"("confirmation_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_concessions" ADD CONSTRAINT "student_fee_concessions_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "admission_academic_sessions"("session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_concessions" ADD CONSTRAINT "student_fee_concessions_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "student_fee_categories"("category_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_payments" ADD CONSTRAINT "student_fee_payments_confirmation_id_fkey" FOREIGN KEY ("confirmation_id") REFERENCES "admission_confirmations"("confirmation_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_allocations" ADD CONSTRAINT "student_fee_allocations_charge_id_fkey" FOREIGN KEY ("charge_id") REFERENCES "student_fee_charges"("charge_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_allocations" ADD CONSTRAINT "student_fee_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "student_fee_payments"("payment_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_allocations" ADD CONSTRAINT "student_fee_allocations_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "student_fee_refunds"("refund_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_refunds" ADD CONSTRAINT "student_fee_refunds_confirmation_id_fkey" FOREIGN KEY ("confirmation_id") REFERENCES "admission_confirmations"("confirmation_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_refunds" ADD CONSTRAINT "student_fee_refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "student_fee_payments"("payment_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_online_orders" ADD CONSTRAINT "student_fee_online_orders_confirmation_id_fkey" FOREIGN KEY ("confirmation_id") REFERENCES "admission_confirmations"("confirmation_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "student_fee_reminder_logs" ADD CONSTRAINT "student_fee_reminder_logs_charge_id_fkey" FOREIGN KEY ("charge_id") REFERENCES "student_fee_charges"("charge_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_parent_students" ADD CONSTRAINT "admission_parent_students_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "admission_parent_accounts"("parent_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_parent_students" ADD CONSTRAINT "admission_parent_students_confirmation_id_fkey" FOREIGN KEY ("confirmation_id") REFERENCES "admission_confirmations"("confirmation_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "fee_structures_classwise_institute_id_class_id_term_name_academ" RENAME TO "fee_structures_classwise_institute_id_class_id_term_name_ac_key";

-- RenameIndex
ALTER INDEX "staff_salary_structures_institute_id_staff_id_effective_from_id" RENAME TO "staff_salary_structures_institute_id_staff_id_effective_fro_idx";

-- ── Rules Prisma cannot express ─────────────────────────────────────────────
ALTER TABLE "student_fee_structures" ADD CONSTRAINT "student_fee_structures_scope_chk" CHECK (
  (scope = 'branch'  AND branch_id IS NOT NULL AND program_id IS NULL AND confirmation_id IS NULL) OR
  (scope = 'class'   AND program_id IS NOT NULL AND branch_id IS NULL AND confirmation_id IS NULL) OR
  (scope = 'student' AND confirmation_id IS NOT NULL AND branch_id IS NULL AND program_id IS NULL)
);
ALTER TABLE "student_fee_structures" ADD CONSTRAINT "student_fee_structures_amount_chk" CHECK (amount >= 0);
ALTER TABLE "student_fee_charges" ADD CONSTRAINT "student_fee_charges_amount_chk" CHECK (amount >= 0);
ALTER TABLE "student_fee_installment_items" ADD CONSTRAINT "student_fee_installment_items_pct_chk" CHECK (percentage > 0 AND percentage <= 100);
ALTER TABLE "student_fee_concessions" ADD CONSTRAINT "student_fee_concessions_value_chk" CHECK (value > 0 AND (mode <> 'percent' OR value <= 100));
ALTER TABLE "student_fee_payments" ADD CONSTRAINT "student_fee_payments_amount_chk" CHECK (amount > 0 AND unallocated_amount >= 0 AND unallocated_amount <= amount);
ALTER TABLE "student_fee_refunds" ADD CONSTRAINT "student_fee_refunds_amount_chk" CHECK (amount > 0);
ALTER TABLE "student_fee_allocations" ADD CONSTRAINT "student_fee_allocations_source_chk" CHECK (
  (payment_id IS NOT NULL AND refund_id IS NULL AND amount > 0) OR
  (refund_id IS NOT NULL AND payment_id IS NULL AND amount < 0)
);
-- A charge carries at most one live late fee; a concession touches a charge at most once.
CREATE UNIQUE INDEX "student_fee_adjustments_one_live_late_fee" ON "student_fee_adjustments"("charge_id") WHERE "type" = 'late_fee' AND "voided_at" IS NULL;
CREATE UNIQUE INDEX "student_fee_adjustments_one_live_concession" ON "student_fee_adjustments"("concession_id", "charge_id") WHERE "concession_id" IS NOT NULL AND "voided_at" IS NULL;
