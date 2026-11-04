-- Edits made in the ERP that still have to reach the LMS.
ALTER TABLE "admission_confirmations" ADD COLUMN "lms_profile_dirty" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "admission_confirmations" ADD COLUMN "lms_pending_docs" JSONB;
