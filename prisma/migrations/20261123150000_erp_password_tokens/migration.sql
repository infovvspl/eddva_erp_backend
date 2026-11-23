-- Owner decision 23 Nov 2026: the owner of a new institute gets an ERP admin account with a one-time set-password link
-- (72 hours) until one login (T3 P10/P11) arrives. ADD-ONLY (data-safety rule): one new table; no existing row changes.
-- Only the SHA-256 of a token is stored, never the token itself.

-- CreateTable
CREATE TABLE "erp_password_tokens" (
    "id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "erp_password_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "erp_password_tokens_token_hash_key" ON "erp_password_tokens"("token_hash");
CREATE INDEX "erp_password_tokens_user_id_idx" ON "erp_password_tokens"("user_id");
