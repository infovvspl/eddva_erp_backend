-- AlterTable
ALTER TABLE "crm_leads" ADD COLUMN     "client_uuid" TEXT;

-- AlterTable
ALTER TABLE "crm_notifications" ADD COLUMN     "read_at" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "crm_leads_institute_id_client_uuid_key" ON "crm_leads"("institute_id", "client_uuid");

-- CreateIndex
CREATE INDEX "crm_notifications_institute_id_recipient_created_at_idx" ON "crm_notifications"("institute_id", "recipient", "created_at");
