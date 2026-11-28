import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PageQueryDto } from './config.dto';
import { AllocationDto } from './ledger.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

// ── Parent portal ───────────────────────────────────────────────────────────

export class ParentLoginDto {
  @ApiProperty({ example: '9876543210', description: 'The phone number or email the school registered you with' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  username: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  password: string;

  @ApiPropertyOptional({ description: 'Only needed when the same login exists at more than one school' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  institute_id?: string;
}

export class ParentChangePasswordDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  current_password: string;

  @ApiProperty({ description: 'At least 8 characters with a letter and a digit' })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  @Matches(/[A-Za-z]/, { message: 'new_password must contain a letter' })
  @Matches(/\d/, { message: 'new_password must contain a digit' })
  new_password: string;
}

export class ParentCreateOrderDto {
  @ApiPropertyOptional({ description: 'Pay everything that is due' })
  @IsOptional()
  @IsBoolean()
  pay_all?: boolean;

  @ApiPropertyOptional({ type: [AllocationDto], description: 'Or choose specific fees (and amounts, if partial payments are allowed)' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => AllocationDto)
  allocations?: AllocationDto[];
}

export class ParentVerifyPaymentDto {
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

// ── Staff: managing parent logins ───────────────────────────────────────────

export class CreateParentAccountDto {
  @ApiProperty({ example: 'Meera Sharma' })
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({ example: '9876543210' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsEmail()
  @MaxLength(120)
  email?: string;

  @ApiPropertyOptional({ description: 'Login name; defaults to the phone number, then the email' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(120)
  username?: string;

  @ApiProperty({ type: [Number], description: 'Students (enrollments) this parent can see' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsInt({ each: true })
  @Min(1, { each: true })
  confirmation_ids: number[];
}

export class UpdateParentAccountDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trim)
  @IsEmail()
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

export class LinkParentStudentDto {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  confirmation_id: number;
}

export class QueryParentAccountDto extends PageQueryDto {
  @ApiPropertyOptional({ description: 'Name, login, phone or email' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  confirmation_id?: number;
}
