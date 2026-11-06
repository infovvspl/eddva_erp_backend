-- Library categories never had created_at/updated_at columns, so the
-- frontend's `new Date(category.created_at)` always parsed `undefined`
-- and rendered "Invalid Date" for every category.
ALTER TABLE "library_categories" ADD COLUMN "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "library_categories" ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
