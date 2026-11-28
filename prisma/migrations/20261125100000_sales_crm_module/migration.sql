-- CreateEnum
CREATE TYPE "CrmNotificationStatus" AS ENUM ('queued', 'sent', 'failed');

-- CreateEnum
CREATE TYPE "CrmStageKind" AS ENUM ('open', 'won', 'lost');

-- CreateEnum
CREATE TYPE "CrmLeadStatus" AS ENUM ('open', 'on_hold', 'won', 'lost');

-- CreateEnum
CREATE TYPE "CrmLeadPriority" AS ENUM ('low', 'medium', 'high', 'urgent');

-- CreateEnum
CREATE TYPE "CrmCustomerType" AS ENUM ('individual', 'organization');

-- CreateEnum
CREATE TYPE "CrmActivityType" AS ENUM ('call', 'meeting', 'visit', 'email', 'whatsapp', 'sms', 'demo', 'note', 'other');

-- CreateEnum
CREATE TYPE "CrmCallDirection" AS ENUM ('inbound', 'outbound');

-- CreateEnum
CREATE TYPE "CrmTaskType" AS ENUM ('follow_up', 'call', 'meeting', 'reminder', 'demo', 'other');

-- CreateEnum
CREATE TYPE "CrmTaskStatus" AS ENUM ('pending', 'completed', 'cancelled');

-- CreateEnum
CREATE TYPE "CrmSaleStatus" AS ENUM ('active', 'cancelled');

-- CreateEnum
CREATE TYPE "CrmCommissionMode" AS ENUM ('flat', 'slab');

-- CreateEnum
CREATE TYPE "CrmCommissionStatus" AS ENUM ('draft', 'approved', 'paid');

-- CreateEnum
CREATE TYPE "CrmTargetPeriod" AS ENUM ('month', 'year');

-- CreateTable
CREATE TABLE "crm_dynamic_roles" (
    "role_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "permissions" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_dynamic_roles_pkey" PRIMARY KEY ("role_id")
);

-- CreateTable
CREATE TABLE "crm_user_dynamic_roles" (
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

    CONSTRAINT "crm_user_dynamic_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_sso_sessions" (
    "session_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "eddva_user_id" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "user_email" TEXT,
    "user_role" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_sso_sessions_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "crm_permissions_catalog" (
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

    CONSTRAINT "crm_permissions_catalog_pkey" PRIMARY KEY ("permission_id")
);

-- CreateTable
CREATE TABLE "crm_notifications" (
    "notification_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" INTEGER NOT NULL,
    "event_type" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'in_app',
    "recipient" TEXT,
    "message" TEXT,
    "status" "CrmNotificationStatus" NOT NULL DEFAULT 'queued',
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_notifications_pkey" PRIMARY KEY ("notification_id")
);

-- CreateTable
CREATE TABLE "crm_settings" (
    "setting_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "lead_prefix" TEXT NOT NULL DEFAULT 'LD',
    "lead_seq" INTEGER NOT NULL DEFAULT 0,
    "sale_prefix" TEXT NOT NULL DEFAULT 'SL',
    "sale_seq" INTEGER NOT NULL DEFAULT 0,
    "duplicate_check" BOOLEAN NOT NULL DEFAULT true,
    "default_reminder_minutes" INTEGER NOT NULL DEFAULT 30,
    "escalation_l1_hours" INTEGER NOT NULL DEFAULT 24,
    "escalation_l2_hours" INTEGER NOT NULL DEFAULT 72,
    "stale_lead_days" INTEGER NOT NULL DEFAULT 14,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_settings_pkey" PRIMARY KEY ("setting_id")
);

-- CreateTable
CREATE TABLE "crm_branches" (
    "branch_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "city" TEXT,
    "address" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_branches_pkey" PRIMARY KEY ("branch_id")
);

-- CreateTable
CREATE TABLE "crm_salespeople" (
    "profile_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "eddva_user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "employee_code" TEXT,
    "branch_id" INTEGER,
    "manager_user_id" TEXT,
    "commission_plan_id" INTEGER,
    "joined_on" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_salespeople_pkey" PRIMARY KEY ("profile_id")
);

-- CreateTable
CREATE TABLE "crm_lead_sources" (
    "source_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_lead_sources_pkey" PRIMARY KEY ("source_id")
);

-- CreateTable
CREATE TABLE "crm_lead_categories" (
    "category_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_lead_categories_pkey" PRIMARY KEY ("category_id")
);

-- CreateTable
CREATE TABLE "crm_stages" (
    "stage_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "CrmStageKind" NOT NULL DEFAULT 'open',
    "position" INTEGER NOT NULL,
    "probability" INTEGER NOT NULL DEFAULT 0,
    "color" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_stages_pkey" PRIMARY KEY ("stage_id")
);

-- CreateTable
CREATE TABLE "crm_customers" (
    "customer_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "customer_no" TEXT NOT NULL,
    "type" "CrmCustomerType" NOT NULL DEFAULT 'individual',
    "name" TEXT NOT NULL,
    "email" TEXT,
    "email_norm" TEXT,
    "phone" TEXT,
    "phone_norm" TEXT,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "postal_code" TEXT,
    "notes" TEXT,
    "branch_id" INTEGER,
    "owner_user_id" TEXT,
    "created_by" TEXT NOT NULL,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_customers_pkey" PRIMARY KEY ("customer_id")
);

-- CreateTable
CREATE TABLE "crm_leads" (
    "lead_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "lead_no" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "company" TEXT,
    "phone" TEXT,
    "phone_norm" TEXT,
    "alt_phone" TEXT,
    "email" TEXT,
    "email_norm" TEXT,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "postal_code" TEXT,
    "source_id" INTEGER,
    "category_id" INTEGER,
    "priority" "CrmLeadPriority" NOT NULL DEFAULT 'medium',
    "stage_id" INTEGER NOT NULL,
    "status" "CrmLeadStatus" NOT NULL DEFAULT 'open',
    "expected_value" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "expected_close_on" DATE,
    "assigned_to" TEXT,
    "branch_id" INTEGER,
    "customer_id" INTEGER,
    "duplicate_of_id" INTEGER,
    "merged_into_id" INTEGER,
    "won_value" DECIMAL(14,2),
    "converted_at" TIMESTAMP(3),
    "lost_reason" TEXT,
    "lost_at" TIMESTAMP(3),
    "next_follow_up_at" TIMESTAMP(3),
    "last_activity_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_by" TEXT NOT NULL,
    "created_by_name" TEXT NOT NULL,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_leads_pkey" PRIMARY KEY ("lead_id")
);

-- CreateTable
CREATE TABLE "crm_contacts" (
    "contact_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "lead_id" INTEGER,
    "customer_id" INTEGER,
    "name" TEXT NOT NULL,
    "designation" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_contacts_pkey" PRIMARY KEY ("contact_id")
);

-- CreateTable
CREATE TABLE "crm_lead_history" (
    "history_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "lead_id" INTEGER NOT NULL,
    "event_type" TEXT NOT NULL,
    "from_value" TEXT,
    "to_value" TEXT,
    "note" TEXT,
    "actor_id" TEXT,
    "actor_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_lead_history_pkey" PRIMARY KEY ("history_id")
);

-- CreateTable
CREATE TABLE "crm_activities" (
    "activity_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "lead_id" INTEGER,
    "customer_id" INTEGER,
    "task_id" INTEGER,
    "type" "CrmActivityType" NOT NULL,
    "direction" "CrmCallDirection",
    "subject" TEXT NOT NULL,
    "notes" TEXT,
    "outcome" TEXT,
    "duration_minutes" INTEGER,
    "location" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "user_id" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "branch_id" INTEGER,
    "client_uuid" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_activities_pkey" PRIMARY KEY ("activity_id")
);

-- CreateTable
CREATE TABLE "crm_tasks" (
    "task_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "lead_id" INTEGER,
    "customer_id" INTEGER,
    "type" "CrmTaskType" NOT NULL DEFAULT 'follow_up',
    "title" TEXT NOT NULL,
    "description" TEXT,
    "due_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3),
    "location" TEXT,
    "priority" "CrmLeadPriority" NOT NULL DEFAULT 'medium',
    "assigned_to" TEXT NOT NULL,
    "assigned_to_name" TEXT NOT NULL,
    "status" "CrmTaskStatus" NOT NULL DEFAULT 'pending',
    "completed_at" TIMESTAMP(3),
    "completion_note" TEXT,
    "outcome" TEXT,
    "cancel_reason" TEXT,
    "reminder_minutes" INTEGER,
    "remind_at" TIMESTAMP(3),
    "reminder_sent_at" TIMESTAMP(3),
    "escalation_level" INTEGER NOT NULL DEFAULT 0,
    "escalated_at" TIMESTAMP(3),
    "escalated_to" TEXT,
    "client_uuid" TEXT,
    "created_by" TEXT NOT NULL,
    "created_by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_tasks_pkey" PRIMARY KEY ("task_id")
);

-- CreateTable
CREATE TABLE "crm_targets" (
    "target_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "period" "CrmTargetPeriod" NOT NULL DEFAULT 'month',
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL DEFAULT 0,
    "revenue_target" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "conversion_target" INTEGER NOT NULL DEFAULT 0,
    "lead_target" INTEGER NOT NULL DEFAULT 0,
    "call_target" INTEGER NOT NULL DEFAULT 0,
    "meeting_target" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_targets_pkey" PRIMARY KEY ("target_id")
);

-- CreateTable
CREATE TABLE "crm_commission_plans" (
    "plan_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mode" "CrmCommissionMode" NOT NULL DEFAULT 'flat',
    "flat_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "slabs" JSONB NOT NULL DEFAULT '[]',
    "min_achievement_pct" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "bonus_threshold_pct" DECIMAL(6,2),
    "bonus_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_commission_plans_pkey" PRIMARY KEY ("plan_id")
);

-- CreateTable
CREATE TABLE "crm_sales" (
    "sale_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "sale_no" TEXT NOT NULL,
    "lead_id" INTEGER,
    "customer_id" INTEGER NOT NULL,
    "user_id" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "branch_id" INTEGER,
    "amount" DECIMAL(14,2) NOT NULL,
    "sale_date" DATE NOT NULL,
    "description" TEXT,
    "status" "CrmSaleStatus" NOT NULL DEFAULT 'active',
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_sales_pkey" PRIMARY KEY ("sale_id")
);

-- CreateTable
CREATE TABLE "crm_sale_payments" (
    "payment_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "sale_id" INTEGER NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "paid_on" DATE NOT NULL,
    "method" TEXT,
    "reference" TEXT,
    "recorded_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_sale_payments_pkey" PRIMARY KEY ("payment_id")
);

-- CreateTable
CREATE TABLE "crm_commissions" (
    "commission_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "plan_id" INTEGER,
    "plan_name" TEXT,
    "sales_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "target_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "achievement_pct" DECIMAL(8,2),
    "commission_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "bonus_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "breakdown" JSONB NOT NULL DEFAULT '[]',
    "status" "CrmCommissionStatus" NOT NULL DEFAULT 'draft',
    "generated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_by" TEXT,
    "approved_at" TIMESTAMP(3),
    "paid_by" TEXT,
    "paid_at" TIMESTAMP(3),
    "payment_reference" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_commissions_pkey" PRIMARY KEY ("commission_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "crm_dynamic_roles_institute_id_name_key" ON "crm_dynamic_roles"("institute_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "crm_user_dynamic_roles_institute_id_eddva_user_id_key" ON "crm_user_dynamic_roles"("institute_id", "eddva_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_user_dynamic_roles_institute_id_username_key" ON "crm_user_dynamic_roles"("institute_id", "username");

-- CreateIndex
CREATE UNIQUE INDEX "crm_sso_sessions_token_hash_key" ON "crm_sso_sessions"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "crm_permissions_catalog_key_key" ON "crm_permissions_catalog"("key");

-- CreateIndex
CREATE INDEX "crm_notifications_institute_id_event_type_idx" ON "crm_notifications"("institute_id", "event_type");

-- CreateIndex
CREATE INDEX "crm_notifications_entity_type_entity_id_idx" ON "crm_notifications"("entity_type", "entity_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_settings_institute_id_key" ON "crm_settings"("institute_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_branches_institute_id_name_key" ON "crm_branches"("institute_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "crm_branches_institute_id_code_key" ON "crm_branches"("institute_id", "code");

-- CreateIndex
CREATE INDEX "crm_salespeople_institute_id_manager_user_id_idx" ON "crm_salespeople"("institute_id", "manager_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_salespeople_institute_id_eddva_user_id_key" ON "crm_salespeople"("institute_id", "eddva_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_lead_sources_institute_id_name_key" ON "crm_lead_sources"("institute_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "crm_lead_categories_institute_id_name_key" ON "crm_lead_categories"("institute_id", "name");

-- CreateIndex
CREATE INDEX "crm_stages_institute_id_position_idx" ON "crm_stages"("institute_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "crm_stages_institute_id_name_key" ON "crm_stages"("institute_id", "name");

-- CreateIndex
CREATE INDEX "crm_customers_institute_id_phone_norm_idx" ON "crm_customers"("institute_id", "phone_norm");

-- CreateIndex
CREATE INDEX "crm_customers_institute_id_email_norm_idx" ON "crm_customers"("institute_id", "email_norm");

-- CreateIndex
CREATE UNIQUE INDEX "crm_customers_institute_id_customer_no_key" ON "crm_customers"("institute_id", "customer_no");

-- CreateIndex
CREATE INDEX "crm_leads_institute_id_assigned_to_status_idx" ON "crm_leads"("institute_id", "assigned_to", "status");

-- CreateIndex
CREATE INDEX "crm_leads_institute_id_stage_id_idx" ON "crm_leads"("institute_id", "stage_id");

-- CreateIndex
CREATE INDEX "crm_leads_institute_id_phone_norm_idx" ON "crm_leads"("institute_id", "phone_norm");

-- CreateIndex
CREATE INDEX "crm_leads_institute_id_email_norm_idx" ON "crm_leads"("institute_id", "email_norm");

-- CreateIndex
CREATE INDEX "crm_leads_institute_id_created_at_idx" ON "crm_leads"("institute_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "crm_leads_institute_id_lead_no_key" ON "crm_leads"("institute_id", "lead_no");

-- CreateIndex
CREATE INDEX "crm_contacts_institute_id_lead_id_idx" ON "crm_contacts"("institute_id", "lead_id");

-- CreateIndex
CREATE INDEX "crm_contacts_institute_id_customer_id_idx" ON "crm_contacts"("institute_id", "customer_id");

-- CreateIndex
CREATE INDEX "crm_lead_history_lead_id_created_at_idx" ON "crm_lead_history"("lead_id", "created_at");

-- CreateIndex
CREATE INDEX "crm_activities_institute_id_user_id_occurred_at_idx" ON "crm_activities"("institute_id", "user_id", "occurred_at");

-- CreateIndex
CREATE INDEX "crm_activities_institute_id_lead_id_occurred_at_idx" ON "crm_activities"("institute_id", "lead_id", "occurred_at");

-- CreateIndex
CREATE INDEX "crm_activities_institute_id_occurred_at_idx" ON "crm_activities"("institute_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "crm_activities_institute_id_client_uuid_key" ON "crm_activities"("institute_id", "client_uuid");

-- CreateIndex
CREATE INDEX "crm_tasks_institute_id_assigned_to_status_due_at_idx" ON "crm_tasks"("institute_id", "assigned_to", "status", "due_at");

-- CreateIndex
CREATE INDEX "crm_tasks_institute_id_status_due_at_idx" ON "crm_tasks"("institute_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "crm_tasks_institute_id_lead_id_idx" ON "crm_tasks"("institute_id", "lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_tasks_institute_id_client_uuid_key" ON "crm_tasks"("institute_id", "client_uuid");

-- CreateIndex
CREATE INDEX "crm_targets_institute_id_year_month_idx" ON "crm_targets"("institute_id", "year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "crm_targets_institute_id_user_id_period_year_month_key" ON "crm_targets"("institute_id", "user_id", "period", "year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "crm_commission_plans_institute_id_name_key" ON "crm_commission_plans"("institute_id", "name");

-- CreateIndex
CREATE INDEX "crm_sales_institute_id_user_id_sale_date_idx" ON "crm_sales"("institute_id", "user_id", "sale_date");

-- CreateIndex
CREATE INDEX "crm_sales_institute_id_sale_date_idx" ON "crm_sales"("institute_id", "sale_date");

-- CreateIndex
CREATE INDEX "crm_sales_institute_id_customer_id_idx" ON "crm_sales"("institute_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_sales_institute_id_sale_no_key" ON "crm_sales"("institute_id", "sale_no");

-- CreateIndex
CREATE INDEX "crm_sale_payments_institute_id_paid_on_idx" ON "crm_sale_payments"("institute_id", "paid_on");

-- CreateIndex
CREATE INDEX "crm_sale_payments_sale_id_idx" ON "crm_sale_payments"("sale_id");

-- CreateIndex
CREATE INDEX "crm_commissions_institute_id_year_month_idx" ON "crm_commissions"("institute_id", "year", "month");

-- CreateIndex
CREATE UNIQUE INDEX "crm_commissions_institute_id_user_id_year_month_key" ON "crm_commissions"("institute_id", "user_id", "year", "month");

-- AddForeignKey
ALTER TABLE "crm_user_dynamic_roles" ADD CONSTRAINT "crm_user_dynamic_roles_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "crm_dynamic_roles"("role_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_salespeople" ADD CONSTRAINT "crm_salespeople_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "crm_branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_salespeople" ADD CONSTRAINT "crm_salespeople_commission_plan_id_fkey" FOREIGN KEY ("commission_plan_id") REFERENCES "crm_commission_plans"("plan_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_stage_id_fkey" FOREIGN KEY ("stage_id") REFERENCES "crm_stages"("stage_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "crm_lead_sources"("source_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "crm_lead_categories"("category_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "crm_branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "crm_customers"("customer_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "crm_leads"("lead_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_contacts" ADD CONSTRAINT "crm_contacts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "crm_customers"("customer_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_lead_history" ADD CONSTRAINT "crm_lead_history_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "crm_leads"("lead_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "crm_leads"("lead_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "crm_customers"("customer_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "crm_tasks"("task_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "crm_leads"("lead_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_tasks" ADD CONSTRAINT "crm_tasks_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "crm_customers"("customer_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_sales" ADD CONSTRAINT "crm_sales_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "crm_leads"("lead_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_sales" ADD CONSTRAINT "crm_sales_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "crm_customers"("customer_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_sales" ADD CONSTRAINT "crm_sales_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "crm_branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_sale_payments" ADD CONSTRAINT "crm_sale_payments_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "crm_sales"("sale_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ═════ Business-rule CHECK constraints (the application enforces these too; the database is the last line of defence) ═════
ALTER TABLE "crm_settings"
  ADD CONSTRAINT "crm_settings_timings_chk" CHECK (
    "default_reminder_minutes" BETWEEN 0 AND 10080
    AND "escalation_l1_hours" >= 1 AND "escalation_l2_hours" >= "escalation_l1_hours"
    AND "stale_lead_days" >= 1);

ALTER TABLE "crm_stages"
  ADD CONSTRAINT "crm_stages_probability_chk" CHECK ("probability" BETWEEN 0 AND 100),
  ADD CONSTRAINT "crm_stages_kind_probability_chk" CHECK (
    ("kind" <> 'won' OR "probability" = 100) AND ("kind" <> 'lost' OR "probability" = 0));

ALTER TABLE "crm_leads"
  ADD CONSTRAINT "crm_leads_value_chk" CHECK ("expected_value" >= 0 AND ("won_value" IS NULL OR "won_value" >= 0)),
  ADD CONSTRAINT "crm_leads_contactable_chk" CHECK ("phone" IS NOT NULL OR "email" IS NOT NULL OR "alt_phone" IS NOT NULL),
  ADD CONSTRAINT "crm_leads_lost_reason_chk" CHECK ("status" <> 'lost' OR ("lost_reason" IS NOT NULL AND "lost_at" IS NOT NULL)),
  ADD CONSTRAINT "crm_leads_won_chk" CHECK ("status" <> 'won' OR ("won_value" IS NOT NULL AND "converted_at" IS NOT NULL AND "customer_id" IS NOT NULL));

ALTER TABLE "crm_contacts"
  ADD CONSTRAINT "crm_contacts_parent_chk" CHECK ("lead_id" IS NOT NULL OR "customer_id" IS NOT NULL);

ALTER TABLE "crm_activities"
  ADD CONSTRAINT "crm_activities_target_chk" CHECK ("lead_id" IS NOT NULL OR "customer_id" IS NOT NULL OR "type" = 'note' OR "type" = 'other'),
  ADD CONSTRAINT "crm_activities_duration_chk" CHECK ("duration_minutes" IS NULL OR "duration_minutes" BETWEEN 0 AND 1440),
  ADD CONSTRAINT "crm_activities_direction_chk" CHECK ("direction" IS NULL OR "type" IN ('call', 'sms', 'whatsapp', 'email'));

ALTER TABLE "crm_tasks"
  ADD CONSTRAINT "crm_tasks_window_chk" CHECK ("end_at" IS NULL OR "end_at" >= "due_at"),
  ADD CONSTRAINT "crm_tasks_reminder_chk" CHECK ("reminder_minutes" IS NULL OR "reminder_minutes" BETWEEN 0 AND 10080),
  ADD CONSTRAINT "crm_tasks_escalation_chk" CHECK ("escalation_level" BETWEEN 0 AND 2),
  ADD CONSTRAINT "crm_tasks_completed_chk" CHECK (("status" = 'completed') = ("completed_at" IS NOT NULL));

ALTER TABLE "crm_targets"
  ADD CONSTRAINT "crm_targets_period_chk" CHECK (
    "year" BETWEEN 2000 AND 2100
    AND (("period" = 'month' AND "month" BETWEEN 1 AND 12) OR ("period" = 'year' AND "month" = 0))),
  ADD CONSTRAINT "crm_targets_values_chk" CHECK (
    "revenue_target" >= 0 AND "conversion_target" >= 0 AND "lead_target" >= 0
    AND "call_target" >= 0 AND "meeting_target" >= 0);

ALTER TABLE "crm_commission_plans"
  ADD CONSTRAINT "crm_commission_plans_pct_chk" CHECK (
    "flat_percent" BETWEEN 0 AND 100 AND "bonus_percent" BETWEEN 0 AND 100
    AND "min_achievement_pct" >= 0 AND ("bonus_threshold_pct" IS NULL OR "bonus_threshold_pct" >= 0));

ALTER TABLE "crm_sales"
  ADD CONSTRAINT "crm_sales_amount_chk" CHECK ("amount" > 0),
  ADD CONSTRAINT "crm_sales_cancel_chk" CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL));

ALTER TABLE "crm_sale_payments"
  ADD CONSTRAINT "crm_sale_payments_amount_chk" CHECK ("amount" > 0);

ALTER TABLE "crm_commissions"
  ADD CONSTRAINT "crm_commissions_period_chk" CHECK ("month" BETWEEN 1 AND 12 AND "year" BETWEEN 2000 AND 2100),
  ADD CONSTRAINT "crm_commissions_amounts_chk" CHECK (
    "sales_amount" >= 0 AND "commission_amount" >= 0 AND "bonus_amount" >= 0
    AND "total_amount" = "commission_amount" + "bonus_amount"),
  ADD CONSTRAINT "crm_commissions_paid_chk" CHECK ("status" <> 'paid' OR "paid_at" IS NOT NULL);

-- One primary contact per lead / customer.
CREATE UNIQUE INDEX "crm_contacts_one_primary_lead" ON "crm_contacts" ("lead_id") WHERE "is_primary" AND "lead_id" IS NOT NULL;
CREATE UNIQUE INDEX "crm_contacts_one_primary_customer" ON "crm_contacts" ("customer_id") WHERE "is_primary" AND "customer_id" IS NOT NULL;
