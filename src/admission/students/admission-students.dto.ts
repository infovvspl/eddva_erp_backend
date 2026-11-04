import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsEmail, IsEnum, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { AdmissionGender } from '@prisma/client';

/** A direct admission: the student form, in the same shape the LMS Add student form collects. */
export class AdmitStudentDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) session_id: number;
  /** The class: an Admission program. */
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) program_id: number;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(150) name: string;
  @ApiProperty({ description: 'The student\'s login email.' }) @IsEmail() email: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() dob?: string;
  @ApiPropertyOptional({ enum: AdmissionGender }) @IsOptional() @IsEnum(AdmissionGender) gender?: AdmissionGender;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) address?: string;
  /** Keep the number a student already has (an import of existing students); otherwise the next one is issued. */
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) enrollment_number?: string;
  /** The rest of the form: parents, Aadhaar, blood group, section, previous school, documents... Only known keys are kept. */
  @ApiPropertyOptional() @IsOptional() @IsObject() profile?: Record<string, unknown>;
}

/** An edit of an admitted student: the same form fields (class, session and enrollment number are not changed here). */
export class UpdateAdmittedStudentDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @IsNotEmpty() @MaxLength(150) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() dob?: string;
  @ApiPropertyOptional({ enum: AdmissionGender }) @IsOptional() @IsEnum(AdmissionGender) gender?: AdmissionGender;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) address?: string;
  @ApiPropertyOptional() @IsOptional() @IsObject() profile?: Record<string, unknown>;
}

export class ImportStudentsDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) session_id: number;
  @ApiProperty({ description: 'Rows of the import CSV, keyed like the web import (name, email, class, section...).' })
  @IsArray() @ArrayMaxSize(1000) @IsObject({ each: true }) records: Record<string, string>[];
}

export class QueryAdmittedStudentsDto {
  @IsOptional() page?: number;
  @IsOptional() limit?: number;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @Type(() => Number) @IsInt() program_id?: number;
  @IsOptional() @Type(() => Number) @IsInt() session_id?: number;
  /** pending | linked */
  @IsOptional() @IsString() sync?: string;
}
