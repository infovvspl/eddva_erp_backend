import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsEmail, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

/** Adding a teacher: the teacher form, in the same shape the LMS Add teacher form collects. */
export class AddTeacherDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(150) full_name: string;
  @ApiProperty({ description: 'The teacher\'s login email (the LMS creates the login from it).' }) @IsEmail() email: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() department?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) designation?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() employment_type?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() date_of_joining?: string;
  /** Keep the employee id a teacher already has (an import of existing teachers); otherwise the next one is issued. */
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) staff_code?: string;
  /** The rest of the form: qualifications, address, health, availability, documents... Only known keys are kept. */
  @ApiPropertyOptional() @IsOptional() @IsObject() profile?: Record<string, unknown>;
}

export class UpdateTeacherDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @IsNotEmpty() @MaxLength(150) full_name?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() department?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) designation?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() employment_type?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() date_of_joining?: string;
  @ApiPropertyOptional() @IsOptional() @IsObject() profile?: Record<string, unknown>;
}

export class ImportTeachersDto {
  @ApiProperty({ description: 'Rows of the teacher import CSV, keyed like the web import (name, email, department...).' })
  @IsArray() @ArrayMaxSize(1000) @IsObject({ each: true }) records: Record<string, string>[];
}

export class QueryTeachersDto {
  @IsOptional() page?: number;
  @IsOptional() limit?: number;
  @IsOptional() @IsString() search?: string;
  /** active | relieved */
  @IsOptional() @IsString() status?: string;
  /** pending | synced */
  @IsOptional() @IsString() sync?: string;
}
