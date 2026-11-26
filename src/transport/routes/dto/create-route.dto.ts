import { IsNotEmpty, IsString, IsOptional, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateRouteDto {
  @ApiPropertyOptional({ description: 'Which branch this is for. Needed only when your role covers more than one branch; otherwise it is your branch.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  branch_id?: string;

  @ApiProperty({ example: 'Downtown Express' })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({ example: 'City Center' })
  @IsString()
  @IsNotEmpty()
  start_location: string;

  @ApiProperty({ example: 'Campus' })
  @IsString()
  @IsNotEmpty()
  end_location: string;
}
