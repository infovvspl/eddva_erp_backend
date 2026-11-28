import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { AttendanceNotificationService } from '../common/attendance-notification.service';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { AttendanceDashboardService } from './dashboard.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

@ApiTags('Attendance / Dashboard')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance')
export class AttendanceDashboardController {
  constructor(
    private readonly svc: AttendanceDashboardService,
    private readonly notifications: AttendanceNotificationService,
  ) {}

  @Get('dashboard')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @RequirePlatformPermission('erp.attendance.dashboard.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: "Today's attendance, pending approvals, biometric health and a 7-day trend" })
  summary(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.summary(actor);
  }

  @Get('notifications')
  @RequirePermission({ resource: 'notifications', action: 'read' })
  @RequirePlatformPermission('erp.attendance.notification.view', { scope: 'all' })
  @ApiOperation({ summary: 'Notification outbox (log only — nothing is delivered externally yet)' })
  async notificationLog(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Query('event_type') eventType?: string,
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const { skip, take, page, limit } = parsePagination({ page: pageRaw, limit: limitRaw });
    const { rows, total } = await this.notifications.list(actor.institute_id, { event_type: eventType, skip, take });
    return { data: rows, pagination: buildMeta(total, page, limit) };
  }
}
