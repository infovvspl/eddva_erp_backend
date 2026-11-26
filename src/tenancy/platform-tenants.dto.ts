import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

/** Same patterns as contracts/schemas (tenantSlug) and the platform's branch code. */
export const TENANT_SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
export const BRANCH_CODE = /^[A-Z0-9_-]{2,16}$/;
/** contracts common.schema.json instituteCode / gstin (B3). */
export const INSTITUTE_CODE = /^[A-Z0-9]{2,6}$/;
export const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export class PlatformBranchDto {
  /** The branch id in eddva-platform. */
  @IsUUID() platformBranchId: string;
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @Matches(BRANCH_CODE) code: string;
  /** CLOSED is final: a closed branch never reopens, and is never deleted. */
  @IsOptional() @IsIn(['ACTIVE', 'CLOSED']) status?: 'ACTIVE' | 'CLOSED';
}

/**
 * Body of POST /internal/platform/tenants: one platform tenant and its branches, in the shape of the platform's
 * tenant.provisioned event plus the ERP institute id it should be known by (the value of the tenant's ERP link).
 */
export class PlatformTenantDto {
  /** The tenant id in eddva-platform. */
  @IsUUID() platformTenantId: string;
  /** The id every ERP table already uses for this institute. */
  @IsString() @MinLength(1) @MaxLength(128) instituteId: string;
  @IsOptional() @Matches(TENANT_SLUG) slug?: string;
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @IsIn(['SCHOOL', 'COACHING']) edition: 'SCHOOL' | 'COACHING';
  @IsIn(['ACTIVE', 'TRIAL', 'SUSPENDED']) status:
    'ACTIVE' | 'TRIAL' | 'SUSPENDED';
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PlatformBranchDto)
  branches?: PlatformBranchDto[];
  /** The tenant's ENABLED erp.* modules (the platform is the master). Absent: the copy the ERP has is kept. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @Matches(/^erp\.[a-z][a-z0-9_]*$/, { each: true })
  modules?: string[];
  /** B10: the institute code (document prefix of a NEW institute). Never changes once set (409). */
  @IsOptional() @Matches(INSTITUTE_CODE) code?: string;
  /** B10: the institute's own GSTIN, printed on its invoices. */
  @IsOptional() @Matches(GSTIN) gstin?: string;
}

/** Body of POST /internal/platform/tenants/{platformTenantId}/owner-invite (contract ErpOwnerInviteRequest). */
export class ErpOwnerInviteDto {
  @IsEmail() @MaxLength(254) email: string;
  @IsString() @MinLength(2) @MaxLength(120) name: string;
}

/** Body of POST /api/auth/set-password (the ERP web's set-password page). */
export class ErpSetPasswordDto {
  @IsString() @MaxLength(128) token: string;
  @IsString() @MaxLength(128) password: string;
}
