-- GPS ingest keys (fix/erp-tracking-ingest-auth). Expand-only: two nullable columns, no default, no backfill.
-- PostgreSQL adds them as a catalogue change (no table rewrite). Existing devices keep working while
-- TRACKING_INGEST_AUTH is off or log; each gets its key before the switch to enforce.
ALTER TABLE "transport_vehicle_gps_devices" ADD COLUMN "ingest_secret_hash" TEXT;
ALTER TABLE "transport_vehicle_gps_devices" ADD COLUMN "ingest_secret_issued_at" TIMESTAMP(3);
