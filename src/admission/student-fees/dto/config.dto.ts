import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { StudentFeeCategoryType, StudentFeeLateType, StudentFeeScope } from '@prisma/client';
import { MAX_AMOUNT } from '../../common/validation';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const toBool = ({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value);

export class PageQueryDto {
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  page?: number;

  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  limit?: number;
}

// ── Branches ────────────────────────────────────────────────────────────────

export class CreateBranchDto {
  @ApiProperty({ example: 'Main Campus' })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({ example: 'MAIN' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  code?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  address?: string;
}

export class UpdateBranchDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  code?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class QueryBranchDto extends PageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  is_active?: boolean;
}

// ── Categories ──────────────────────────────────────────────────────────────

export class CreateFeeCategoryDto {
  @ApiProperty({ example: 'Tuition Fee' })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @ApiProperty({ example: 'TUITION', description: 'Short unique code: letters, digits, dash or underscore' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @Matches(/^[A-Z0-9_-]{2,20}$/, { message: 'code must be 2–20 letters, digits, dashes or underscores' })
  code: string;

  @ApiProperty({ enum: StudentFeeCategoryType })
  @IsEnum(StudentFeeCategoryType)
  type: StudentFeeCategoryType;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string;
}

export class UpdateFeeCategoryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ enum: StudentFeeCategoryType })
  @IsOptional()
  @IsEnum(StudentFeeCategoryType)
  type?: StudentFeeCategoryType;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class QueryFeeCategoryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: StudentFeeCategoryType })
  @IsOptional()
  @IsEnum(StudentFeeCategoryType)
  type?: StudentFeeCategoryType;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  is_active?: boolean;
}

// ── Installment plans ───────────────────────────────────────────────────────

export class InstallmentItemDto {
  @ApiProperty({ example: 'Term 1' })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  label: string;

  @ApiProperty({ example: 40, description: 'Percent of the fee; all items together must make 100' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  percentage: number;

  @ApiProperty({ example: '2027-04-10' })
  @IsDateString()
  due_date: string;
}

export class CreateInstallmentPlanDto {
  @ApiProperty({ example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  session_id: number;

  @ApiProperty({ example: 'Three terms' })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiProperty({ type: [InstallmentItemDto] })
  @IsArray()
  @ArrayMinSize(2, { message: 'An installment plan needs at least 2 installments' })
  @ArrayMaxSize(24)
  @ValidateNested({ each: true })
  @Type(() => InstallmentItemDto)
  items: InstallmentItemDto[];
}

export class UpdateInstallmentPlanDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;

  @ApiPropertyOptional({ type: [InstallmentItemDto], description: 'Replaces the schedule; affects fees generated afterwards only' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(24)
  @ValidateNested({ each: true })
  @Type(() => InstallmentItemDto)
  items?: InstallmentItemDto[];
}

export class QueryInstallmentPlanDto extends PageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  session_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  is_active?: boolean;
}

// ── Fee structures ──────────────────────────────────────────────────────────

export class CreateStudentFeeStructureDto {
  @ApiProperty({ example: 1, description: 'Academic year' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  session_id: number;

  @ApiProperty({ enum: StudentFeeScope, description: 'branch = every class of a branch, class = one program, student = one student (overrides the others)' })
  @IsEnum(StudentFeeScope)
  scope: StudentFeeScope;

  @ApiPropertyOptional({ description: 'Required for scope=branch' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branch_id?: number;

  @ApiPropertyOptional({ description: 'Required for scope=class' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  program_id?: number;

  @ApiPropertyOptional({ description: 'Required for scope=student (the student\'s confirmation id)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  confirmation_id?: number;

  @ApiProperty({ example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  category_id: number;

  @ApiProperty({ example: 45000, description: 'Total for the year. 0 on a student line waives that category for the student.' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_AMOUNT)
  amount: number;

  @ApiPropertyOptional({ example: '2027-04-10', description: 'Due date when charged in one go; defaults to the first installment\'s date when a plan is chosen' })
  @IsOptional()
  @IsDateString()
  due_date?: string;

  @ApiPropertyOptional({ description: 'Split the amount over an installment plan of the same academic year' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  installment_plan_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  notes?: string;
}

export class UpdateStudentFeeStructureDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_AMOUNT)
  amount?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  due_date?: string;

  @ApiPropertyOptional({ description: 'null removes the installment plan' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  installment_plan_id?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  notes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class QueryStudentFeeStructureDto extends PageQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  session_id?: number;

  @ApiPropertyOptional({ enum: StudentFeeScope })
  @IsOptional()
  @IsEnum(StudentFeeScope)
  scope?: StudentFeeScope;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  branch_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  program_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  confirmation_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  category_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  is_active?: boolean;
}

// ── Settings ────────────────────────────────────────────────────────────────

export class UpdateFeeSettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  late_fee_enabled?: boolean;

  @ApiPropertyOptional({ enum: StudentFeeLateType, description: 'flat = once, per_day = every day late, percent = % of the fee once' })
  @IsOptional()
  @IsEnum(StudentFeeLateType)
  late_fee_type?: StudentFeeLateType;

  @ApiPropertyOptional({ example: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_AMOUNT)
  late_fee_value?: number;

  @ApiPropertyOptional({ example: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  late_fee_grace_days?: number;

  @ApiPropertyOptional({ description: 'Most a single charge can attract; null removes the limit' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_AMOUNT)
  late_fee_cap?: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allow_partial_payment?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allow_online_payment?: boolean;

  @ApiPropertyOptional({ example: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(MAX_AMOUNT)
  min_online_amount?: number;

  @ApiPropertyOptional({ example: [7, 1], description: 'Days before a due date to remind' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(60, { each: true })
  reminder_days_before?: number[];

  @ApiPropertyOptional({ example: 7, description: 'Repeat the overdue reminder every N days; 0 = never' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(90)
  overdue_reminder_every?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  receipt_header?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  receipt_footer?: string | null;
}
