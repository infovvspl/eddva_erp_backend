import { IsBoolean, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

export class CreateAttendanceCustomPermissionDto {
  @ApiProperty({ example: 'student_attendance', description: 'Target resource key' })
  @IsString()
  @IsNotEmpty()
  resource: string;

  @ApiProperty({ example: 'export', description: 'Action key' })
  @IsString()
  @IsNotEmpty()
  action: string;

  @ApiProperty({ example: 'Export Attendance Directory' })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({ example: 'Attendance Directory' })
  @IsString()
  @IsNotEmpty()
  category: string;

  @ApiPropertyOptional({ example: 'Allows exporting the attendance directory' })
  @IsOptional()
  @IsString()
  description?: string;
}

export class UpdateAttendanceCustomPermissionDto extends PartialType(
  CreateAttendanceCustomPermissionDto,
) {
  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}
