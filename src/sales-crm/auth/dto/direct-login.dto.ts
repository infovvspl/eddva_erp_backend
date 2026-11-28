import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CrmDirectLoginDto {
  @ApiProperty({
    example: 'salesperson_asha',
    description: 'Username or user email',
  })
  @IsString()
  @IsNotEmpty()
  username: string;

  @ApiProperty({
    example: 'SalesCrm#2026',
    description: 'User login password',
  })
  @IsString()
  @IsNotEmpty()
  password: string;

  @ApiPropertyOptional({
    example: '',
    description:
      'Leave empty in almost all cases. Only needed when the same username exists in more than one institute (the API then answers 400 asking for it). An empty value is treated as omitted.',
  })
  @IsOptional()
  @IsString()
  institute_id?: string;

  @ApiPropertyOptional({
    enum: ['web', 'mobile'],
    description:
      'The salesperson mobile app passes "mobile" and receives a 14-day token instead of a 24-hour one.',
  })
  @IsOptional()
  @IsIn(['web', 'mobile'])
  client?: 'web' | 'mobile';
}
