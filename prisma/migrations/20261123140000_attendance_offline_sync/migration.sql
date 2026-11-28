-- CreateEnum
CREATE TYPE "AttendanceSyncStatus" AS ENUM ('success', 'partial', 'failed');

-- AlterTable
ALTER TABLE "attendance_biometric_punches" ADD COLUMN     "is_delayed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sync_id" INTEGER;

-- AlterTable
ALTER TABLE "attendance_settings" ADD COLUMN     "device_offline_after_minutes" INTEGER NOT NULL DEFAULT 15;

-- CreateTable
CREATE TABLE "attendance_sync_logs" (
    "sync_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "device_id" INTEGER NOT NULL,
    "batch_id" TEXT,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "total_count" INTEGER NOT NULL DEFAULT 0,
    "accepted_count" INTEGER NOT NULL DEFAULT 0,
    "duplicate_count" INTEGER NOT NULL DEFAULT 0,
    "matched_count" INTEGER NOT NULL DEFAULT 0,
    "unmatched_count" INTEGER NOT NULL DEFAULT 0,
    "rejected_count" INTEGER NOT NULL DEFAULT 0,
    "delayed_count" INTEGER NOT NULL DEFAULT 0,
    "oldest_punch_at" TIMESTAMP(3),
    "newest_punch_at" TIMESTAMP(3),
    "status" "AttendanceSyncStatus" NOT NULL DEFAULT 'failed',
    "error_summary" TEXT,
    "errors" JSONB,

CONSTRAINT "attendance_sync_logs_pkey" PRIMARY KEY ("sync_id")
);

-- CreateIndex
CREATE INDEX "attendance_sync_logs_institute_id_received_at_idx" ON "attendance_sync_logs"("institute_id", "received_at");

-- CreateIndex
CREATE INDEX "attendance_sync_logs_device_id_received_at_idx" ON "attendance_sync_logs"("device_id", "received_at");

-- CreateIndex
CREATE INDEX "attendance_sync_logs_institute_id_status_idx" ON "attendance_sync_logs"("institute_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "attendance_sync_logs_device_id_batch_id_key" ON "attendance_sync_logs"("device_id", "batch_id");

-- AddForeignKey
ALTER TABLE "attendance_biometric_punches" ADD CONSTRAINT "attendance_biometric_punches_sync_id_fkey" FOREIGN KEY ("sync_id") REFERENCES "attendance_sync_logs"("sync_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_sync_logs" ADD CONSTRAINT "attendance_sync_logs_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "attendance_biometric_devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;
