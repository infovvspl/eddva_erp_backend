import { Transform } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Prisma } from '@prisma/client';

/** `entityType` values written to the shared audit log and to the notification outbox. */
export const CRM_ENTITY = {
  LEAD: 'crm_lead',
  TASK: 'crm_task',
  SALE: 'crm_sale',
  COMMISSION: 'crm_commission',
  CUSTOMER: 'crm_customer',
  TARGET: 'crm_target',
  STAGE: 'crm_stage',
  SETTINGS: 'crm_settings',
} as const;

/** Trims strings; leaves everything else alone. */
export const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** A blank optional field ("") means "not provided" — so it must not trip validators such as @IsEmail(). */
export const emptyToUndefined = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string'
    ? value.trim() === ''
      ? undefined
      : value.trim()
    : value;

/** Query-string booleans arrive as the strings 'true' / 'false'. */
export const toBool = ({ value }: { value: unknown }): unknown =>
  value === 'true' || value === true || value === '1'
    ? true
    : value === 'false' || value === false || value === '0'
      ? false
      : value;

/** Optional comma-separated list → array of trimmed strings. */
export const toList = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
    : value;

export class PageQueryDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  q?: string;
}

export function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
}

/** `Prisma.TransactionClient` or the plain client — both expose the same model delegates. */
export type Db = Prisma.TransactionClient;
