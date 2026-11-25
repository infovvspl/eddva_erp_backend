import { IsBoolean, IsInt, IsNotEmpty, IsOptional, IsString, Min, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

export class CreateVehicleDto {
  @ApiPropertyOptional({ description: 'Which branch this is for. Needed only when your role covers more than one branch; otherwise it is your branch.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  branch_id?: string;

  @ApiProperty({ example: 'DL1P 1234' })
  @IsString()
  @IsNotEmpty()
  registration_number: string;

  @ApiPropertyOptional({ example: 40, default: 40 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number;

  @ApiPropertyOptional({ example: 'Tata Starbus' })
  @IsOptional()
  @IsString()
  model?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}
