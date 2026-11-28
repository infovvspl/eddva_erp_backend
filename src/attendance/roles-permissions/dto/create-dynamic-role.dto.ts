import {
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class AttendancePermissionRuleDto {
  @ApiProperty({ example: 'student_attendance', description: 'Target resource name' })
  @IsString()
  @IsNotEmpty()
  resource: string;

  @ApiProperty({
    example: ['read', 'create'],
    description: 'List of allowed action keys on this resource',
    type: [String],
  })
  @IsArray()
  @IsString({ each: true })
  actions: string[];
}

export class CreateAttendanceDynamicRoleDto {
  @ApiProperty({ example: 'Class Teacher' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({
    example: 'Marks student attendance for their classes',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiProperty({
    type: [AttendancePermissionRuleDto],
    example: [
      { resource: 'students', actions: ['read'] },
      {
        resource: 'student_attendance',
        actions: ['read', 'mark'],
      },
    ],
    description: 'Dynamic Permission Matrix rules array',
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AttendancePermissionRuleDto)
  permissions: AttendancePermissionRuleDto[];
}
