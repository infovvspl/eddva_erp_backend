import { Body, CanActivate, Controller, ExecutionContext, Get, HttpCode, Injectable, NotFoundException, Param, ParseIntPipe, Post, Put, Query, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { createHash, timingSafeEqual } from 'node:crypto';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import { RequirePermission } from '../auth/require-permissions.decorator';
import type { AttActor } from '../common/att-actor';
import { GpsAttendanceService } from './gps-attendance.service';

/** ERP_GPS_ATTENDANCE (default OFF). */
export function gpsAttendanceEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.ERP_GPS_ATTENDANCE ?? '').trim().toLowerCase() === 'true';
}
function assertOn(): void {
  if (!gpsAttendanceEnabled()) throw new NotFoundException();
}

export const LMS_GPS_KEY_HEADER = 'x-lms-gps-key';
const digest = (v: string) => createHash('sha256').update(v).digest();

/**
 * The LMS calling for a student. Its own key (ERP_LMS_GPS_KEY): the ERP's other keys open other doors. Switch off: the routes do
 * not exist. No key configured: nothing gets in.
 */
@Injectable()
export class LmsGpsServiceKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    assertOn();
    const expected = process.env.ERP_LMS_GPS_KEY ?? '';
    const given = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>().headers[LMS_GPS_KEY_HEADER];
    if (!expected || typeof given !== 'string' || !timingSafeEqual(digest(expected), digest(given))) {
      throw new UnauthorizedException('Invalid service key');
    }
    return true;
  }
}

export class PositionDto {
  @IsNumber() @IsLatitude() latitude: number;
  @IsNumber() @IsLongitude() longitude: number;
  @IsNumber() @Min(0) @Max(100000) accuracy: number;
}

export class LmsStudentDto {
  @IsUUID() platformTenantId: string;
  @Matches(/^lms_coaching:[0-9a-f-]{36}$/i) userRef: string;
  @IsString() @MaxLength(200) name: string;
  @IsArray() @ArrayMaxSize(50) @IsUUID(undefined, { each: true }) platformBranchIds: string[];
}

export class LmsPunchDto extends LmsStudentDto {
  @IsIn(['in', 'out']) direction: 'in' | 'out';
  @IsNumber() @IsLatitude() latitude: number;
  @IsNumber() @IsLongitude() longitude: number;
  @IsNumber() @Min(0) @Max(100000) accuracy: number;
}

export class SiteDto {
  @IsNumber() @IsLatitude() latitude: number;
  @IsNumber() @IsLongitude() longitude: number;
  @IsInt() @Min(30) @Max(2000) radiusM: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class RecordsQueryDto {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) day?: string;
  @IsOptional() @IsIn(['accepted', 'review', 'approved', 'rejected']) status?: string;
  @IsOptional() @IsIn(['student', 'employee']) personType?: 'student' | 'employee';
}

export class DecisionDto {
  @IsIn(['approved', 'rejected']) decision: 'approved' | 'rejected';
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

/** Server to server: the LMS acts for the student who is signed in there. */
@ApiTags('Attendance / GPS (LMS)')
@UseGuards(LmsGpsServiceKeyGuard)
@Controller('internal/lms/attendance-gps')
export class LmsGpsController {
  constructor(private readonly svc: GpsAttendanceService) {}

  /** Today's state and the recent days. */
  @Post('read')
  @HttpCode(200)
  async read(@Body() dto: LmsStudentDto) {
    const person = await this.svc.lmsStudent(dto);
    const [me, history] = await Promise.all([this.svc.me(person), this.svc.history(person)]);
    return { ...me, history };
  }

  @Post('punch')
  @HttpCode(200)
  async punch(@Body() dto: LmsPunchDto) {
    const person = await this.svc.lmsStudent(dto);
    return dto.direction === 'in' ? this.svc.checkIn(person, dto) : this.svc.checkOut(person, dto);
  }
}

/**
 * Employees check in from the ERP; admins set locations and review. There is no "my own attendance" permission in the contracts, so
 * the self routes use the attendance view permission, which teachers hold. They act only on the signed-in person.
 */
@ApiTags('Attendance / GPS')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/gps')
export class GpsController {
  constructor(private readonly svc: GpsAttendanceService) {}

  @Get('me')
  @RequirePlatformPermission('erp.attendance.student_attendance.view', { scope: 'branch', anyBranch: true })
  async me(@AttendanceUser() actor: AttActor) {
    assertOn();
    return this.svc.me(await this.svc.employee(actor));
  }

  @Get('history')
  @RequirePlatformPermission('erp.attendance.student_attendance.view', { scope: 'branch', anyBranch: true })
  async history(@AttendanceUser() actor: AttActor) {
    assertOn();
    return this.svc.history(await this.svc.employee(actor));
  }

  @Post('check-in')
  @RequirePlatformPermission('erp.attendance.student_attendance.view', { scope: 'branch', anyBranch: true })
  async checkIn(@AttendanceUser() actor: AttActor, @Body() dto: PositionDto) {
    assertOn();
    return this.svc.checkIn(await this.svc.employee(actor), dto);
  }

  @Post('check-out')
  @RequirePlatformPermission('erp.attendance.student_attendance.view', { scope: 'branch', anyBranch: true })
  async checkOut(@AttendanceUser() actor: AttActor, @Body() dto: PositionDto) {
    assertOn();
    return this.svc.checkOut(await this.svc.employee(actor), dto);
  }

  @Get('sites')
  @RequirePermission({ resource: 'settings', action: 'read' })
  @RequirePlatformPermission('erp.attendance.settings.view', { scope: 'branch', anyBranch: true })
  sites(@AttendanceUser() actor: AttActor) {
    assertOn();
    return this.svc.sites(actor);
  }

  @Put('sites/:branchId')
  @RequirePermission({ resource: 'settings', action: 'update' })
  @RequirePlatformPermission('erp.attendance.settings.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: "Set a branch's location and radius (30 to 2000 metres)" })
  setSite(@AttendanceUser() actor: AttActor, @Param('branchId', ParseIntPipe) branchId: number, @Body() dto: SiteDto) {
    assertOn();
    return this.svc.setSite(actor, branchId, dto);
  }

  @Get('records')
  @RequirePermission({ resource: 'student_attendance', action: 'read' })
  @RequirePlatformPermission('erp.attendance.student_attendance.view', { scope: 'branch', anyBranch: true })
  records(@AttendanceUser() actor: AttActor, @Query() q: RecordsQueryDto) {
    assertOn();
    return this.svc.records(actor, q);
  }

  @Post('records/:id/decision')
  @RequirePermission({ resource: 'student_attendance', action: 'approve' })
  @RequirePlatformPermission('erp.attendance.student_attendance.approve', { scope: 'branch', anyBranch: true })
  decide(@AttendanceUser() actor: AttActor, @Param('id', ParseIntPipe) id: number, @Body() dto: DecisionDto) {
    assertOn();
    return this.svc.decide(actor, id, dto.decision, dto.note);
  }
}
