-- WP3a, step 1 of 2: the ERP's own registry of institutes and branches. Expand-only: new enums and tables, nothing
-- existing is touched, and nothing here runs at boot. Written by hand from the Prisma diff; the five pre-existing
-- differences between the migrations and schema.prisma are NOT fixed here (see src/tenancy/README.md).

-- CreateEnum
CREATE TYPE "ErpTenantEdition" AS ENUM ('SCHOOL', 'COACHING');

-- CreateEnum
CREATE TYPE "ErpTenantStatus" AS ENUM ('ACTIVE', 'TRIAL', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "ErpTenantSource" AS ENUM ('BACKFILL', 'PLATFORM', 'MANUAL');

-- CreateEnum
CREATE TYPE "ErpBranchStatus" AS ENUM ('ACTIVE', 'CLOSED');

-- CreateTable
CREATE TABLE "erp_tenants" (
    "id" TEXT NOT NULL,
    "institute_id" TEXT NOT NULL,
    "platform_tenant_id" TEXT,
    "slug" TEXT,
    "name" TEXT NOT NULL,
    "edition" "ErpTenantEdition" NOT NULL DEFAULT 'SCHOOL',
    "status" "ErpTenantStatus" NOT NULL DEFAULT 'ACTIVE',
    "source" "ErpTenantSource" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "erp_tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "erp_branches" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "platform_branch_id" TEXT,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" "ErpBranchStatus" NOT NULL DEFAULT 'ACTIVE',
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "erp_branches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "erp_tenants_institute_id_key" ON "erp_tenants"("institute_id");

-- CreateIndex
CREATE UNIQUE INDEX "erp_tenants_platform_tenant_id_key" ON "erp_tenants"("platform_tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "erp_tenants_slug_key" ON "erp_tenants"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "erp_branches_platform_branch_id_key" ON "erp_branches"("platform_branch_id");

-- CreateIndex
CREATE INDEX "erp_branches_tenant_id_idx" ON "erp_branches"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "erp_branches_tenant_id_code_key" ON "erp_branches"("tenant_id", "code");

-- AddForeignKey
ALTER TABLE "erp_branches" ADD CONSTRAINT "erp_branches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "erp_tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
