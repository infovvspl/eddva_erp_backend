import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  StudentFeeApprovalStatus,
  StudentFeeConcessionKind,
  StudentFeeConcessionMode,
  StudentFeeChannel,
  StudentFeePayMode,
  StudentFeeRefundStatus,
} from '@prisma/client';
import { MAX_AMOUNT } from '../../common/validation';
import { PageQueryDto } from './config.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const toBool = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

const money = () => [Type(() => Number), IsNumber({ maxDecimalPlaces: 2 }), Min(0.01), Max(MAX_AMOUNT)];
function Money() {
  return (target: object, key: string) => money().forEach((d) => d(target, key));
}

// ── Ledger ──────────────────────────────────────────────────────────────────

export class QueryFeeStudentsDto extends PageQueryDto {
  @ApiPropertyOptional({ description: 'Academic year whose fees the totals cover; omit for all years' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  session_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  program_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  branch_id?: number;

  @ApiPropertyOptional({ enum: ['due', 'overdue', 'paid', 'no_fees'] })
  @IsOptional()
  @IsIn(['due', 'overdue', 'paid', 'no_fees'])
  status?: 'due' | 'overdue' | 'paid' | 'no_fees';

  @ApiPropertyOptional({ description: 'Student name, enrollment number, application number or guardian contact' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class QueryLedgerDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  session_id?: number;
}

export class GenerateFeesDto {
  @ApiProperty({ description: 'Academic year to raise fees for' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  session_id: number;

  @ApiPropertyOptional({ description: 'Bill students admitted in this year instead (continuing students). Defaults to session_id.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  from_session_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  program_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  branch_id?: number;

  @ApiPropertyOptional({ type: [Number], description: 'Limit to these students' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsInt({ each: true })
  confirmation_ids?: number[];

  @ApiPropertyOptional({ description: 'Report what would be created without creating it' })
  @IsOptional()
  @IsBoolean()
  dry_run?: boolean;
}

export class CreateChargeDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  confirmation_id: number;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  session_id: number;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  category_id: number;

  @ApiPropertyOptional({ example: 'Annual day fee', description: 'Defaults to the category name' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  label?: string;

  @ApiProperty({ example: 500 })
  @Money()
  amount: number;

  @ApiProperty({ example: '2027-06-30' })
  @IsDateString()
  due_date: string;
}

export class CancelChargeDto {
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}

export class AdjustChargeDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  charge_id: number;

  @ApiProperty({ enum: ['debit', 'credit'], description: 'debit raises what is owed, credit lowers it' })
  @IsIn(['debit', 'credit'])
  direction: 'debit' | 'credit';

  @ApiProperty({ example: 250 })
  @Money()
  amount: number;

  @ApiProperty({ example: 'Corrected billing error' })
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}

export class WaiveLateFeeDto {
  @ApiProperty()
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}

// ── Payments ────────────────────────────────────────────────────────────────

export class AllocationDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  charge_id: number;

  @ApiProperty()
  @Money()
  amount: number;
}

export class CollectFeeDto {
  @ApiProperty({ description: 'The student (confirmation id)' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  confirmation_id: number;

  @ApiProperty({ example: 12000 })
  @Money()
  amount: number;

  @ApiProperty({ example: '2027-04-12' })
  @IsDateString()
  payment_date: string;

  @ApiProperty({ enum: StudentFeePayMode })
  @IsEnum(StudentFeePayMode)
  mode: StudentFeePayMode;

  @ApiPropertyOptional({ description: 'UPI/transaction id, card slip, cheque number… Required for every non-cash payment' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  transaction_ref?: string;

  @ApiPropertyOptional({
    type: [AllocationDto],
    description: 'Pay specific charges / installments. Omit to apply the amount to the oldest dues first. Must add up to `amount`.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => AllocationDto)
  allocations?: AllocationDto[];

  @ApiPropertyOptional({ description: 'Client key; replaying it returns the original receipt instead of recording a second payment' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  idempotency_key?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  remarks?: string;
}

export class QueryFeePaymentDto extends PageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  confirmation_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  program_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  branch_id?: number;

  @ApiPropertyOptional({ enum: StudentFeePayMode })
  @IsOptional()
  @IsEnum(StudentFeePayMode)
  mode?: StudentFeePayMode;

  @ApiPropertyOptional({ enum: StudentFeeChannel })
  @IsOptional()
  @IsEnum(StudentFeeChannel)
  channel?: StudentFeeChannel;

  @ApiPropertyOptional({ description: 'Receipt number, transaction reference, student name or enrollment number' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ example: '2027-04-01' })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({ example: '2027-04-30' })
  @IsOptional()
  @IsString()
  to?: string;
}

// ── Concessions & scholarships ──────────────────────────────────────────────

export class CreateConcessionDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  confirmation_id: number;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  session_id: number;

  @ApiProperty({ enum: StudentFeeConcessionKind })
  @IsEnum(StudentFeeConcessionKind)
  kind: StudentFeeConcessionKind;

  @ApiProperty({ example: 'Merit scholarship' })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({ description: 'Only this fee category; omit for every charge of the year' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  category_id?: number;

  @ApiProperty({ enum: StudentFeeConcessionMode, description: 'percent of each matching charge, or a fixed amount spread over them oldest-due first' })
  @IsEnum(StudentFeeConcessionMode)
  mode: StudentFeeConcessionMode;

  @ApiProperty({ example: 25 })
  @Money()
  value: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class DecisionDto {
  @ApiPropertyOptional({ description: 'Required when rejecting or revoking' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class QueryConcessionDto extends PageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  confirmation_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  session_id?: number;

  @ApiPropertyOptional({ enum: StudentFeeConcessionKind })
  @IsOptional()
  @IsEnum(StudentFeeConcessionKind)
  kind?: StudentFeeConcessionKind;

  @ApiPropertyOptional({ enum: StudentFeeApprovalStatus })
  @IsOptional()
  @IsEnum(StudentFeeApprovalStatus)
  status?: StudentFeeApprovalStatus;
}

// ── Refunds ─────────────────────────────────────────────────────────────────

export class CreateRefundDto {
  @ApiProperty({ description: 'The payment (receipt) being refunded' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  payment_id: number;

  @ApiProperty({ example: 2000 })
  @Money()
  amount: number;

  @ApiProperty({ example: 'Duplicate payment' })
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;

  @ApiPropertyOptional({ enum: StudentFeePayMode, description: 'How the money goes back; defaults to the original payment mode' })
  @IsOptional()
  @IsEnum(StudentFeePayMode)
  mode?: StudentFeePayMode;
}

export class ApproveRefundDto {
  @ApiPropertyOptional({ description: 'Bank / UPI reference of the payout. Required for non-cash refunds.' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  transaction_ref?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class QueryRefundDto extends PageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  confirmation_id?: number;

  @ApiPropertyOptional({ enum: StudentFeeRefundStatus })
  @IsOptional()
  @IsEnum(StudentFeeRefundStatus)
  status?: StudentFeeRefundStatus;
}

// ── Reports ─────────────────────────────────────────────────────────────────

export class FeeReportQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  session_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  program_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  branch_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  category_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  confirmation_id?: number;

  @ApiPropertyOptional({ enum: StudentFeePayMode })
  @IsOptional()
  @IsEnum(StudentFeePayMode)
  mode?: StudentFeePayMode;

  @ApiPropertyOptional({ example: '2027-04-01', description: 'Collections on or after this date' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ example: '2027-04-30' })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ description: 'Dues counted as of this date (default today)' })
  @IsOptional()
  @IsDateString()
  as_of?: string;

  @ApiPropertyOptional({ description: 'json | csv | xlsx | pdf' })
  @IsOptional()
  @IsString()
  format?: string;
}

export { toBool };
