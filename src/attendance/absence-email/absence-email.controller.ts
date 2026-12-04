import { Body, Controller, Get, NotFoundException, ParseIntPipe, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEmail, IsInt, MaxLength, ValidateIf, ValidateNested } from 'class-validator';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { absenceEmailEnabled, AbsenceEmailService } from './absence-email.service';

export class GuardianEmailDto {
  @IsInt()
  student_id: number;

  /** null or empty clears it. */
  @ValidateIf((o: GuardianEmailDto) => !!o.email)
  @IsEmail()
  @MaxLength(254)
  email: string | null;
}

export class SaveGuardianEmailsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => GuardianEmailDto)
  entries: GuardianEmailDto[];
}

function assertOn(): void {
  if (!absenceEmailEnabled()) throw new NotFoundException('Cannot GET this route');
}

@ApiTags('Attendance / Absence emails')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/guardian-emails')
export class AbsenceEmailController {
  constructor(private readonly svc: AbsenceEmailService) {}

  @Get()
  @RequirePermission({ resource: 'students', action: 'read' })
  @RequirePlatformPermission('erp.attendance.student.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: "A section's students with the parent's email and the last absence email (ERP_ABSENCE_EMAIL)" })
  list(@AttendanceUser() actor: AttendancePlatformUser, @Query('section_id', ParseIntPipe) sectionId: number) {
    assertOn();
    return this.svc.list(actor, sectionId);
  }

  @Put()
  @RequirePermission({ resource: 'students', action: 'update' })
  @RequirePlatformPermission('erp.attendance.student.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: "Set parents' email addresses" })
  save(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: SaveGuardianEmailsDto) {
    assertOn();
    return this.svc.save(actor, dto.entries);
  }
}
