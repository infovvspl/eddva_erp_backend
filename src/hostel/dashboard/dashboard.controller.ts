import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiPropertyOptional,
} from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { HostelJwtGuard } from '../auth/hostel-jwt.guard';
import { HostelInstituteAdminViewOnlyGuard } from '../auth/hostel-institute-admin-view-only.guard';
import { HostelPermissionsGuard } from '../auth/hostel-permissions.guard';
import {
  RequirePermission,
  RequirePermissions,
} from '../auth/require-permissions.decorator';
import { HostelAccessService } from '../common/hostel-access.service';
import { HostelUser } from '../auth/hostel-user.decorator';
import type { HoActor } from '../common/ho-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { HostelPlatformUser } from '../auth/hostel-auth.service';
import { DashboardService } from './dashboard.service';

class DashboardQueryDto {
  @ApiPropertyOptional({
    example: '2026-09-21',
    description: 'Day for the attendance and mess sections (default today)',
  })
  @IsOptional()
  @IsString()
  date?: string;
}

@ApiTags('Hostel / Dashboard')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    HostelJwtGuard,
    HostelInstituteAdminViewOnlyGuard,
    HostelPermissionsGuard,
  ),
)
@Controller('api/hostel/dashboard')
export class DashboardController {
  constructor(
    private readonly svc: DashboardService,
    private readonly access: HostelAccessService,
  ) {}

  @Get('summary')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({
    summary:
      'Everything on one screen: occupancy, gate, attendance, complaints, mess — and fees when the caller holds invoices:read',
  })
  @RequirePlatformPermission('erp.hostel.dashboard.view', { scope: 'branch', anyBranch: true })
  async summary(
    @HostelUser() user: HoActor,
    @Query() query: DashboardQueryDto,
  ) {
    // Fee totals are finance data: only shown to callers who may read invoices.
    const includeFees = await this.access.hasPermission(
      user,
      'invoices',
      'read',
    );
    return this.svc.summary(user, query.date, includeFees);
  }

  @Get('occupancy')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({
    summary:
      'Blocks, rooms (available/full/maintenance), beds, occupied/vacant places, occupancy %, resident status counts',
  })
  @RequirePlatformPermission('erp.hostel.dashboard.view', { scope: 'branch', anyBranch: true })
  occupancy(@HostelUser() user: HoActor) {
    return this.svc.occupancy(user);
  }

  @Get('gate-status')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({
    summary:
      'Currently out, expected returns today, overdue, todays outings and returns, pending approvals',
  })
  @RequirePlatformPermission('erp.hostel.dashboard.view', { scope: 'branch', anyBranch: true })
  gate(@HostelUser() user: HoActor) {
    return this.svc.gateStatus(user);
  }

  @Get('attendance')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({
    summary:
      'Present / absent / on leave / unaccounted absences for a day, by session',
  })
  @RequirePlatformPermission('erp.hostel.dashboard.view', { scope: 'branch', anyBranch: true })
  attendance(
    @HostelUser() user: HoActor,
    @Query() query: DashboardQueryDto,
  ) {
    return this.svc.attendanceStats(user, query.date);
  }

  @Get('complaints')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({
    summary: 'Open, in progress, urgent, unassigned, resolved complaints',
  })
  @RequirePlatformPermission('erp.hostel.dashboard.view', { scope: 'branch', anyBranch: true })
  complaints(@HostelUser() user: HoActor) {
    return this.svc.complaints(user);
  }

  @Get('fees')
  @RequirePermissions(
    { resource: 'dashboard', action: 'read' },
    { resource: 'invoices', action: 'read' },
  )
  @ApiOperation({ summary: 'Total due, paid, outstanding, overdue invoices' })
  @RequirePlatformPermission('erp.hostel.fee.view', { scope: 'branch', anyBranch: true })
  fees(@HostelUser() user: HoActor) {
    return this.svc.fees(user);
  }

  @Get('mess')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({
    summary: "Today's expected meals, opted in/out, consumed, missed",
  })
  @RequirePlatformPermission('erp.hostel.dashboard.view', { scope: 'branch', anyBranch: true })
  mess(
    @HostelUser() user: HoActor,
    @Query() query: DashboardQueryDto,
  ) {
    return this.svc.messStats(user, query.date);
  }
}
