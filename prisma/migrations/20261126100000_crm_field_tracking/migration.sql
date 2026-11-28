-- CreateTable
CREATE TABLE "crm_tracking_settings" (
    "tracking_setting_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "hours_start" TEXT NOT NULL DEFAULT '07:00',
    "hours_end" TEXT NOT NULL DEFAULT '21:00',
    "default_radius_m" INTEGER NOT NULL DEFAULT 200,
    "max_accuracy_m" INTEGER NOT NULL DEFAULT 100,
    "require_photo" BOOLEAN NOT NULL DEFAULT false,
    "ping_seconds" INTEGER NOT NULL DEFAULT 60,
    "gap_minutes" INTEGER NOT NULL DEFAULT 5,
    "live_stale_minutes" INTEGER NOT NULL DEFAULT 10,
    "consent_version" INTEGER NOT NULL DEFAULT 1,
    "consent_text" TEXT,
    "telephony_token_hash" TEXT,
    "telephony_token_hint" TEXT,
    "telephony_token_created_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_tracking_settings_pkey" PRIMARY KEY ("tracking_setting_id")
);

-- CreateTable
CREATE TABLE "crm_location_consents" (
    "consent_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "accepted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawn_at" TIMESTAMP(3),

    CONSTRAINT "crm_location_consents_pkey" PRIMARY KEY ("consent_id")
);

-- CreateTable
CREATE TABLE "crm_duty_sessions" (
    "session_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "consent_id" INTEGER NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "ended_at" TIMESTAMP(3),
    "end_reason" TEXT,
    "start_received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "client_uuid" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_duty_sessions_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "crm_location_points" (
    "point_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "session_id" INTEGER NOT NULL,
    "user_id" TEXT NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "accuracy_m" DOUBLE PRECISION NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_location_points_pkey" PRIMARY KEY ("point_id")
);

-- CreateTable
CREATE TABLE "crm_sites" (
    "site_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "lead_id" INTEGER,
    "customer_id" INTEGER,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "radius_m" INTEGER,
    "label" TEXT,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "set_by" TEXT NOT NULL,
    "set_by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_sites_pkey" PRIMARY KEY ("site_id")
);

-- CreateTable
CREATE TABLE "crm_visits" (
    "visit_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "lead_id" INTEGER,
    "customer_id" INTEGER,
    "task_id" INTEGER,
    "activity_id" INTEGER,
    "session_id" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'open',
    "purpose" TEXT,
    "notes" TEXT,
    "outcome" TEXT,
    "check_in_at" TIMESTAMP(3) NOT NULL,
    "check_in_lat" DOUBLE PRECISION NOT NULL,
    "check_in_lng" DOUBLE PRECISION NOT NULL,
    "check_in_accuracy_m" DOUBLE PRECISION NOT NULL,
    "check_in_received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "check_out_at" TIMESTAMP(3),
    "check_out_lat" DOUBLE PRECISION,
    "check_out_lng" DOUBLE PRECISION,
    "check_out_accuracy_m" DOUBLE PRECISION,
    "check_out_received_at" TIMESTAMP(3),
    "site_lat" DOUBLE PRECISION,
    "site_lng" DOUBLE PRECISION,
    "site_radius_m" INTEGER,
    "geofence_status" TEXT NOT NULL,
    "check_in_distance_m" INTEGER,
    "check_out_distance_m" INTEGER,
    "outside_reason" TEXT,
    "flags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reviewed_by" TEXT,
    "reviewed_by_name" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "review_verdict" TEXT,
    "review_note" TEXT,
    "cancel_reason" TEXT,
    "client_uuid" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_visits_pkey" PRIMARY KEY ("visit_id")
);

-- CreateTable
CREATE TABLE "crm_visit_photos" (
    "photo_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "visit_id" INTEGER NOT NULL,
    "file_path" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "caption" TEXT,
    "captured_at" TIMESTAMP(3),
    "file_modified_at" TIMESTAMP(3),
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "accuracy_m" DOUBLE PRECISION,
    "uploaded_by" TEXT NOT NULL,
    "client_uuid" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_visit_photos_pkey" PRIMARY KEY ("photo_id")
);

-- CreateTable
CREATE TABLE "crm_call_events" (
    "call_event_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "provider_call_id" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "from_number" TEXT NOT NULL,
    "to_number" TEXT NOT NULL,
    "agent_number" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL,
    "duration_seconds" INTEGER NOT NULL DEFAULT 0,
    "call_status" TEXT NOT NULL,
    "recording_url" TEXT,
    "user_id" TEXT,
    "lead_id" INTEGER,
    "customer_id" INTEGER,
    "activity_id" INTEGER,
    "match_status" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_call_events_pkey" PRIMARY KEY ("call_event_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "crm_tracking_settings_institute_id_key" ON "crm_tracking_settings"("institute_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_tracking_settings_telephony_token_hash_key" ON "crm_tracking_settings"("telephony_token_hash");

-- CreateIndex
CREATE INDEX "crm_location_consents_institute_id_user_id_version_idx" ON "crm_location_consents"("institute_id", "user_id", "version");

-- CreateIndex
CREATE INDEX "crm_duty_sessions_institute_id_user_id_started_at_idx" ON "crm_duty_sessions"("institute_id", "user_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "crm_duty_sessions_institute_id_client_uuid_key" ON "crm_duty_sessions"("institute_id", "client_uuid");

-- CreateIndex
CREATE INDEX "crm_location_points_institute_id_user_id_recorded_at_idx" ON "crm_location_points"("institute_id", "user_id", "recorded_at");

-- CreateIndex
CREATE UNIQUE INDEX "crm_location_points_session_id_recorded_at_key" ON "crm_location_points"("session_id", "recorded_at");

-- CreateIndex
CREATE UNIQUE INDEX "crm_sites_lead_id_key" ON "crm_sites"("lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_sites_customer_id_key" ON "crm_sites"("customer_id");

-- CreateIndex
CREATE INDEX "crm_sites_institute_id_idx" ON "crm_sites"("institute_id");

-- CreateIndex
CREATE INDEX "crm_visits_institute_id_user_id_check_in_at_idx" ON "crm_visits"("institute_id", "user_id", "check_in_at");

-- CreateIndex
CREATE INDEX "crm_visits_institute_id_check_in_at_idx" ON "crm_visits"("institute_id", "check_in_at");

-- CreateIndex
CREATE INDEX "crm_visits_institute_id_lead_id_idx" ON "crm_visits"("institute_id", "lead_id");

-- CreateIndex
CREATE INDEX "crm_visits_institute_id_customer_id_idx" ON "crm_visits"("institute_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "crm_visits_institute_id_client_uuid_key" ON "crm_visits"("institute_id", "client_uuid");

-- CreateIndex
CREATE INDEX "crm_visit_photos_visit_id_idx" ON "crm_visit_photos"("visit_id");

-- CreateIndex
CREATE INDEX "crm_visit_photos_institute_id_sha256_idx" ON "crm_visit_photos"("institute_id", "sha256");

-- CreateIndex
CREATE UNIQUE INDEX "crm_visit_photos_institute_id_client_uuid_key" ON "crm_visit_photos"("institute_id", "client_uuid");

-- CreateIndex
CREATE INDEX "crm_call_events_institute_id_started_at_idx" ON "crm_call_events"("institute_id", "started_at");

-- CreateIndex
CREATE INDEX "crm_call_events_institute_id_match_status_idx" ON "crm_call_events"("institute_id", "match_status");

-- CreateIndex
CREATE UNIQUE INDEX "crm_call_events_institute_id_provider_call_id_key" ON "crm_call_events"("institute_id", "provider_call_id");

-- AddForeignKey
ALTER TABLE "crm_duty_sessions" ADD CONSTRAINT "crm_duty_sessions_consent_id_fkey" FOREIGN KEY ("consent_id") REFERENCES "crm_location_consents"("consent_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_location_points" ADD CONSTRAINT "crm_location_points_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "crm_duty_sessions"("session_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_sites" ADD CONSTRAINT "crm_sites_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "crm_leads"("lead_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_sites" ADD CONSTRAINT "crm_sites_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "crm_customers"("customer_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_visits" ADD CONSTRAINT "crm_visits_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "crm_leads"("lead_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_visits" ADD CONSTRAINT "crm_visits_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "crm_customers"("customer_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_visits" ADD CONSTRAINT "crm_visits_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "crm_tasks"("task_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_visits" ADD CONSTRAINT "crm_visits_activity_id_fkey" FOREIGN KEY ("activity_id") REFERENCES "crm_activities"("activity_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_visits" ADD CONSTRAINT "crm_visits_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "crm_duty_sessions"("session_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_visit_photos" ADD CONSTRAINT "crm_visit_photos_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "crm_visits"("visit_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Business rules the database itself guarantees (new tables only).
ALTER TABLE "crm_tracking_settings"
  ADD CONSTRAINT "crm_tracking_settings_hours_check" CHECK ("hours_start" < "hours_end"),
  ADD CONSTRAINT "crm_tracking_settings_limits_check" CHECK (
    "default_radius_m" BETWEEN 25 AND 5000 AND "max_accuracy_m" BETWEEN 10 AND 1000
    AND "ping_seconds" BETWEEN 15 AND 600 AND "gap_minutes" BETWEEN 2 AND 60
    AND "live_stale_minutes" BETWEEN 2 AND 120 AND "consent_version" >= 1);

ALTER TABLE "crm_duty_sessions"
  ADD CONSTRAINT "crm_duty_sessions_times_check" CHECK ("ended_at" IS NULL OR "ended_at" >= "started_at");
CREATE UNIQUE INDEX "crm_duty_sessions_one_open_per_user" ON "crm_duty_sessions"("institute_id", "user_id") WHERE "ended_at" IS NULL;

ALTER TABLE "crm_location_points"
  ADD CONSTRAINT "crm_location_points_position_check" CHECK (
    "latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180 AND "accuracy_m" >= 0);

ALTER TABLE "crm_sites"
  ADD CONSTRAINT "crm_sites_one_parent_check" CHECK (("lead_id" IS NULL) <> ("customer_id" IS NULL)),
  ADD CONSTRAINT "crm_sites_position_check" CHECK ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180),
  ADD CONSTRAINT "crm_sites_radius_check" CHECK ("radius_m" IS NULL OR "radius_m" BETWEEN 25 AND 5000);

ALTER TABLE "crm_visits"
  ADD CONSTRAINT "crm_visits_status_check" CHECK ("status" IN ('open', 'completed', 'cancelled')),
  ADD CONSTRAINT "crm_visits_geofence_check" CHECK ("geofence_status" IN ('inside', 'outside', 'uncertain', 'no_site')),
  ADD CONSTRAINT "crm_visits_check_in_position_check" CHECK (
    "check_in_lat" BETWEEN -90 AND 90 AND "check_in_lng" BETWEEN -180 AND 180 AND "check_in_accuracy_m" >= 0),
  ADD CONSTRAINT "crm_visits_completed_check" CHECK (
    "status" <> 'completed' OR ("check_out_at" IS NOT NULL AND "check_out_lat" IS NOT NULL AND "check_out_lng" IS NOT NULL)),
  ADD CONSTRAINT "crm_visits_times_check" CHECK ("check_out_at" IS NULL OR "check_out_at" >= "check_in_at"),
  ADD CONSTRAINT "crm_visits_review_check" CHECK (
    ("review_verdict" IS NULL AND "reviewed_by" IS NULL)
    OR ("review_verdict" IN ('accepted', 'rejected') AND "reviewed_by" IS NOT NULL AND "reviewed_by" <> "user_id"));
CREATE UNIQUE INDEX "crm_visits_one_open_per_user" ON "crm_visits"("institute_id", "user_id") WHERE "status" = 'open';

ALTER TABLE "crm_visit_photos"
  ADD CONSTRAINT "crm_visit_photos_size_check" CHECK ("size_bytes" > 0);

ALTER TABLE "crm_call_events"
  ADD CONSTRAINT "crm_call_events_direction_check" CHECK ("direction" IN ('inbound', 'outbound')),
  ADD CONSTRAINT "crm_call_events_duration_check" CHECK ("duration_seconds" >= 0),
  ADD CONSTRAINT "crm_call_events_match_check" CHECK (
    "match_status" IN ('logged', 'unmatched_agent', 'unmatched_party', 'ambiguous_party'));
