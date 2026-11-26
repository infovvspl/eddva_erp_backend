import { IsEmail, IsInt, IsNotEmpty, IsOptional, IsString, Min, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class CreateEmployeeDto {
  @ApiProperty({ example: 'Priya Sharma' })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({ example: 1, description: 'department_id' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  department_id: number;

  @ApiPropertyOptional({ example: 'Front Desk Executive' })
  @IsOptional()
  @IsString()
  designation?: string;

  @ApiPropertyOptional({ example: 'priya.sharma@school.edu' })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: '9876543210' })
  @IsOptional()
  @IsString()
  phone?: string;

  @ApiPropertyOptional({
    description: 'Platform branch id. With a platform token: the branch this record belongs to (needed when your role covers more than one branch). Ignored for the module login: the record then belongs to the whole institute.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  branch_id?: string;
}
