import {
  Body,
  Controller,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { PlatformServiceKeyGuard } from '../../tenancy/platform-service-key.guard';
import { StaffMembersService } from './staff-members.service';

/** Contract ErpStaffFromLms (owner decision 23 Nov 2026: a teacher is an employee). */
export class StaffFromLmsDto {
  @IsUUID() lmsTeacherId: string;
  @IsString() @MinLength(1) @MaxLength(40) employeeId: string;
  @IsString() @MinLength(1) @MaxLength(150) fullName: string;
  @IsOptional()
  @ValidateIf((o: StaffFromLmsDto) => o.email !== null)
  @IsEmail()
  @MaxLength(254)
  email?: string | null;
  @IsOptional()
  @ValidateIf((o: StaffFromLmsDto) => o.phone !== null)
  @IsString()
  @MaxLength(20)
  phone?: string | null;
  @IsIn(['teaching', 'non_teaching']) staffType: 'teaching' | 'non_teaching';
  @IsOptional()
  @ValidateIf((o: StaffFromLmsDto) => o.designation !== null)
  @IsString()
  @MaxLength(120)
  designation?: string | null;
  @IsOptional()
  @ValidateIf((o: StaffFromLmsDto) => o.dateOfJoining !== null)
  @Type(() => String)
  @IsDateString()
  dateOfJoining?: string | null;
}

export interface StaffFromLmsResult {
  state: 'created' | 'updated' | 'unchanged';
  staffId: number;
  staffCode: string;
}

/**
 * The LMS → ERP employee link for platform institutes (contract upsertErpStaffFromLms). Same prefix, service key and
 * ERP_PLATFORM_SYNC switch as the other internal platform routes; 404 while the ERP does not have the tenant.
 */
@Controller('internal/platform/tenants')
@UseGuards(PlatformServiceKeyGuard)
export class StaffFromLmsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly staff: StaffMembersService,
  ) {}

  @Post(':platformTenantId/staff-from-lms')
  @HttpCode(200)
  async upsert(
    @Param('platformTenantId', new ParseUUIDPipe()) platformTenantId: string,
    @Body() dto: StaffFromLmsDto,
  ): Promise<StaffFromLmsResult> {
    const tenant = await this.prisma.erpTenant.findUnique({
      where: { platform_tenant_id: platformTenantId },
      select: { institute_id: true },
    });
    if (!tenant) throw new NotFoundException('This tenant is not in the ERP');
    return this.staff.upsertFromLms(tenant.institute_id, dto);
  }
}
