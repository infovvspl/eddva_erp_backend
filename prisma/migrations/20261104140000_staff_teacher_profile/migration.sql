-- The full teacher form for teaching staff, and edits that still have to reach the LMS.
ALTER TABLE "staff_members" ADD COLUMN "profile" JSONB;
ALTER TABLE "staff_members" ADD COLUMN "lms_profile_dirty" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "staff_members" ADD COLUMN "lms_pending_docs" JSONB;
