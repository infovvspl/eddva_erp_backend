import { IsBoolean, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

export class CreateCrmCustomPermissionDto {
  @ApiProperty({ example: 'leads', description: 'Target resource key' })
  @IsString()
  @IsNotEmpty()
  resource: string;

  @ApiProperty({ example: 'export', description: 'Action key' })
  @IsString()
  @IsNotEmpty()
  action: string;

  @ApiProperty({ example: 'Export Lead Directory' })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({ example: 'Lead Directory' })
  @IsString()
  @IsNotEmpty()
  category: string;

  @ApiPropertyOptional({ example: 'Allows exporting the crm directory' })
  @IsOptional()
  @IsString()
  description?: string;
}

export class UpdateCrmCustomPermissionDto extends PartialType(
  CreateCrmCustomPermissionDto,
) {
  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}
