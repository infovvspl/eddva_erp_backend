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

@ApiTags('Attendance / Dashboard')
@ApiBearerAuth()
@UseGuards(AttendanceJwtGuard, AttendancePermissionsGuard)
@Controller('api/attendance')
export class AttendanceDashboardController {
  constructor(
    private readonly svc: AttendanceDashboardService,
    private readonly notifications: AttendanceNotificationService,
  ) {}

  @Get('dashboard')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({ summary: "Today's attendance, pending approvals, biometric health and a 7-day trend" })
  summary(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.summary(actor.institute_id);
  }

  @Get('notifications')
  @RequirePermission({ resource: 'notifications', action: 'read' })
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
