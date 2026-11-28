import { IsDateString, IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { AttendanceEmployeeType } from '@prisma/client';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

/** Common filters shared by the attendance summary and report endpoints. */
export class ScopeQueryDto {
  @ApiPropertyOptional({ example: 1 }) @IsOptional() @Type(() => Number) @IsInt() branch_id?: number;
  @ApiPropertyOptional({ example: 1 }) @IsOptional() @Type(() => Number) @IsInt() class_id?: number;
  @ApiPropertyOptional({ example: 1 }) @IsOptional() @Type(() => Number) @IsInt() section_id?: number;
  @ApiPropertyOptional({ example: 1 }) @IsOptional() @Type(() => Number) @IsInt() subject_id?: number;
  @ApiPropertyOptional({ example: 1 }) @IsOptional() @Type(() => Number) @IsInt() student_id?: number;
  @ApiPropertyOptional({ example: 1 }) @IsOptional() @Type(() => Number) @IsInt() employee_id?: number;
  @ApiPropertyOptional({ example: '2026-11-23' }) @IsOptional() @IsDateString() date?: string;
  @ApiPropertyOptional({ example: '2026-11-01' }) @IsOptional() @IsDateString() from?: string;
  @ApiPropertyOptional({ example: '2026-11-30' }) @IsOptional() @IsDateString() to?: string;
  @ApiPropertyOptional({ example: 2026 }) @IsOptional() @Type(() => Number) @IsInt() @Min(2000) @Max(2100) year?: number;
  @ApiPropertyOptional({ example: 11 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(12) month?: number;
}

export class StaffScopeQueryDto extends ScopeQueryDto {
  @ApiPropertyOptional({ enum: AttendanceEmployeeType })
  @IsOptional()
  @IsEnum(AttendanceEmployeeType)
  employee_type?: AttendanceEmployeeType;
}
