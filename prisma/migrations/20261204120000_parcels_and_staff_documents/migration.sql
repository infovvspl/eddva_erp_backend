-- Front office parcel/courier register and staff documents: two NEW tables. Expand-only: nothing existing is touched.
CREATE TABLE "front_office_parcels" (
    "parcel_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "branch_id" TEXT,
    "direction" TEXT NOT NULL,
    "courier_name" TEXT NOT NULL,
    "tracking_number" TEXT,
    "sender_name" TEXT NOT NULL,
    "recipient_name" TEXT NOT NULL,
    "recipient_phone" TEXT,
    "description" TEXT,
    "status" TEXT NOT NULL,
    "handed_to" TEXT,
    "handled_at" TIMESTAMP(3),
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "front_office_parcels_pkey" PRIMARY KEY ("parcel_id")
);
CREATE INDEX "front_office_parcels_institute_id_status_idx" ON "front_office_parcels"("institute_id", "status");
CREATE INDEX "front_office_parcels_institute_id_branch_id_idx" ON "front_office_parcels"("institute_id", "branch_id");

CREATE TABLE "staff_documents" (
    "document_id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "staff_id" INTEGER NOT NULL,
    "doc_type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_path" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "expires_on" DATE,
    "uploaded_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_documents_pkey" PRIMARY KEY ("document_id")
);
CREATE INDEX "staff_documents_institute_id_staff_id_idx" ON "staff_documents"("institute_id", "staff_id");
