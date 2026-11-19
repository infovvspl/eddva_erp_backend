-- Document numbers per institute AND per financial year (fix/erp-document-numbering).
-- Expand-only: two NEW tables. No existing table, row or document number is changed. The old shared counter table
-- number_sequences stays as it is (no longer written), so rolling the code back needs no database change.

CREATE TABLE "institute_document_sequences" (
    "id" SERIAL NOT NULL,
    "institute_id" TEXT NOT NULL,
    "series" TEXT NOT NULL,
    "financial_year" TEXT NOT NULL,
    "last_number" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "institute_document_sequences_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "institute_document_sequences_key" ON "institute_document_sequences"("institute_id", "series", "financial_year");

CREATE TABLE "institute_document_formats" (
    "institute_id" TEXT NOT NULL,
    "series" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "width" INTEGER NOT NULL DEFAULT 5,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "institute_document_formats_pkey" PRIMARY KEY ("institute_id","series")
);
