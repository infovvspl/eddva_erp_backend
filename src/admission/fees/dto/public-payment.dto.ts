import { IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateRazorpayOrderDto {
  @ApiPropertyOptional({ description: 'The token from the payment link (?t=...). Required.' })
  @IsOptional()
  @IsString()
  token?: string;

  @ApiPropertyOptional({ description: 'OLD links only, and only while ADMISSION_PUBLIC_PAYMENT_AUTH=both: the application number from the link.' })
  @IsOptional()
  @IsString()
  application_number?: string;
}

export class VerifyRazorpayPaymentDto extends CreateRazorpayOrderDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  razorpay_order_id: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  razorpay_payment_id: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  razorpay_signature: string;
}
