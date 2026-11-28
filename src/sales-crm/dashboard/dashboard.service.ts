import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { CrmJwtGuard } from '../auth/crm-jwt.guard';
import { CrmPermissionsGuard } from '../auth/crm-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { CrmUser } from '../auth/crm-user.decorator';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { PageQueryDto, toBool } from '../common/crm-common';
import { CrmCoreService } from '../common/crm-core.service';
import {
  ADMIN_RECIPIENT,
  CrmNotificationService,
} from '../common/crm-notification.service';
import { achievementPct, num, r2 } from '../common/crm-logic';
import { buildMeta, parsePagination } from '../common/pagination.util';
import {
  dateOnly,
  dayRange,
  localYmd,
  monthRange,
} from '../common/crm-time.util';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

export class NotificationQueryDto extends PageQueryDto {
  @IsOptional() @Transform(toBool) @IsBoolean() unread?: boolean;
}

export class MarkReadDto {
  /** Omit to mark everything read. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  ids?: number[];
}

/** Who this user's notifications are addressed to. */
export function recipientsOf(
  actor: CrmPlatformUser,
  isAdmin: boolean,
): string[] {
  return isAdmin
    ? [actor.eddva_user_id, ADMIN_RECIPIENT]
    : [actor.eddva_user_id];
}

@Injectable()
export class CrmDashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly notifications: CrmNotificationService,
  ) {}

  async overview(actor: CrmPlatformUser) {
    const inst = actor.institute_id;
    const vis = await this.core.visibility(actor);
    const settings = await this.core.settings(inst);
    const tz = settings.timezone;
    const now = new Date();
    const todayYmd = localYmd(now, tz);
    const day = dayRange(todayYmd, tz);
    const month = monthRange(
      Number(todayYmd.slice(0, 4)),
      Number(todayYmd.slice(5, 7)),
      tz,
    );
    const ids = vis.all ? undefined : vis.ids;

    const leadScope: Prisma.CrmLeadWhereInput = ids
      ? {
          OR: [
            { assigned_to: { in: ids } },
            { assigned_to: null, created_by: { in: ids } },
            // a lead of the caller's branch that nobody owns yet
            ...(!vis.all && vis.branchIds?.length ? [{ assigned_to: null, branch_id: { in: vis.branchIds } }] : []),
          ],
        }
      : {};
    const leadBase: Prisma.CrmLeadWhereInput = {
      institute_id: inst,
      archived_at: null,
      ...leadScope,
    };
    const openWhere: Prisma.CrmLeadWhereInput = {
      ...leadBase,
      status: { in: ['open', 'on_hold'] },
    };
    const taskBase: Prisma.CrmTaskWhereInput = {
      institute_id: inst,
      ...(ids ? { assigned_to: { in: ids } } : {}),
    };
    const pendingTasks: Prisma.CrmTaskWhereInput = {
      ...taskBase,
      status: 'pending',
    };
    const staleCutoff = new Date(
      now.getTime() - settings.stale_lead_days * 86400000,
    );

    const [
      stages,
      byStage,
      newToday,
      newMonth,
      convMonth,
      lostMonth,
      salesMonth,
      collectedMonth,
      targets,
      overdue,
      dueToday,
      escalated,
      callsToday,
      meetingsToday,
      topSales,
      bySource,
      stale,
      unassigned,
      recent,
      dueSoon,
    ] = await Promise.all([
      this.prisma.crmStage.findMany({
        where: { institute_id: inst, is_active: true },
        orderBy: [{ position: 'asc' }, { stage_id: 'asc' }],
      }),
      this.prisma.crmLead.groupBy({
        by: ['stage_id'],
        where: openWhere,
        _count: { _all: true },
        _sum: { expected_value: true },
      }),
      this.prisma.crmLead.count({
        where: { ...leadBase, created_at: { gte: day.start, lt: day.end } },
      }),
      this.prisma.crmLead.count({
        where: { ...leadBase, created_at: { gte: month.start, lt: month.end } },
      }),
      this.prisma.crmLead.count({
        where: {
          ...leadBase,
          converted_at: { gte: month.start, lt: month.end },
        },
      }),
      this.prisma.crmLead.count({
        where: { ...leadBase, lost_at: { gte: month.start, lt: month.end } },
      }),
      this.prisma.crmSale.aggregate({
        where: {
          institute_id: inst,
          status: 'active',
          sale_date: { gte: dateOnly(month.from), lte: dateOnly(month.to) },
          ...(ids ? { user_id: { in: ids } } : {}),
        },
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.crmSalePayment.aggregate({
        where: {
          institute_id: inst,
          paid_on: { gte: dateOnly(month.from), lte: dateOnly(month.to) },
          sale: { status: 'active', ...(ids ? { user_id: { in: ids } } : {}) },
        },
        _sum: { amount: true },
      }),
      this.prisma.crmTarget.aggregate({
        where: {
          institute_id: inst,
          period: 'month',
          year: Number(todayYmd.slice(0, 4)),
          month: Number(todayYmd.slice(5, 7)),
          ...(ids ? { user_id: { in: ids } } : {}),
        },
        _sum: { revenue_target: true, conversion_target: true },
      }),
      this.prisma.crmTask.count({
        where: { ...pendingTasks, due_at: { lt: now } },
      }),
      this.prisma.crmTask.count({
        where: { ...pendingTasks, due_at: { gte: day.start, lt: day.end } },
      }),
      this.prisma.crmTask.count({
        where: { ...pendingTasks, escalation_level: { gt: 0 } },
      }),
      this.prisma.crmActivity.count({
        where: {
          institute_id: inst,
          type: 'call',
          occurred_at: { gte: day.start, lt: day.end },
          ...(ids ? { user_id: { in: ids } } : {}),
        },
      }),
      this.prisma.crmActivity.count({
        where: {
          institute_id: inst,
          type: { in: ['meeting', 'visit', 'demo'] },
          occurred_at: { gte: day.start, lt: day.end },
          ...(ids ? { user_id: { in: ids } } : {}),
        },
      }),
      this.prisma.crmSale.groupBy({
        by: ['user_id'],
        where: {
          institute_id: inst,
          status: 'active',
          sale_date: { gte: dateOnly(month.from), lte: dateOnly(month.to) },
          ...(ids ? { user_id: { in: ids } } : {}),
        },
        _sum: { amount: true },
        _count: { _all: true },
        orderBy: { _sum: { amount: 'desc' } },
        take: 5,
      }),
      this.prisma.crmLead.groupBy({
        by: ['source_id'],
        where: { ...leadBase, created_at: { gte: month.start, lt: month.end } },
        _count: { _all: true },
      }),
      this.prisma.crmLead.count({
        where: {
          ...openWhere,
          OR: [
            { last_activity_at: { lt: staleCutoff } },
            { last_activity_at: null, created_at: { lt: staleCutoff } },
          ],
        },
      }),
      vis.all || vis.branchIds
        ? this.prisma.crmLead.count({
            where: { ...openWhere, assigned_to: null },
          })
        : Promise.resolve(0),
      this.prisma.crmLead.findMany({
        where: leadBase,
        include: { stage: { select: { name: true, color: true } } },
        orderBy: { created_at: 'desc' },
        take: 8,
      }),
      this.prisma.crmTask.findMany({
        where: {
          ...pendingTasks,
          due_at: {
            gte: day.start,
            lt: new Date(day.end.getTime() + 86400000),
          },
        },
        include: { lead: { select: { lead_id: true, name: true } } },
        orderBy: { due_at: 'asc' },
        take: 8,
      }),
    ]);
    const sourceNames = new Map(
      (
        await this.prisma.crmLeadSource.findMany({
          where: { institute_id: inst },
        })
      ).map((s) => [s.source_id, s.name]),
    );
    const names = await this.core.userNames(inst, [
      ...topSales.map((t) => t.user_id),
      ...recent.map((r) => r.assigned_to),
    ]);
    const sBy = new Map(byStage.map((s) => [s.stage_id, s]));
    const pipeline = stages.map((s) => {
      const a = sBy.get(s.stage_id);
      const value = num(a?._sum.expected_value);
      return {
        stage_id: s.stage_id,
        name: s.name,
        kind: s.kind,
        color: s.color,
        count: a?._count._all ?? 0,
        value,
        weighted_value: r2((value * s.probability) / 100),
      };
    });
    const open = pipeline.filter((p) => p.kind === 'open');
    const revenue = num(salesMonth._sum.amount);
    const revenueTarget = num(targets._sum.revenue_target);
    const convTarget = targets._sum.conversion_target ?? 0;
    return {
      as_of: now.toISOString(),
      scope: vis.all ? 'institute' : 'team',
      leads: {
        open: open.reduce((n, p) => n + p.count, 0),
        open_value: r2(open.reduce((n, p) => n + p.value, 0)),
        weighted_forecast: r2(open.reduce((n, p) => n + p.weighted_value, 0)),
        new_today: newToday,
        new_this_month: newMonth,
        converted_this_month: convMonth,
        lost_this_month: lostMonth,
        win_rate_this_month:
          convMonth + lostMonth > 0
            ? r2((convMonth / (convMonth + lostMonth)) * 100)
            : null,
        stale,
        unassigned,
      },
      pipeline,
      revenue_this_month: {
        sales: salesMonth._count._all,
        booked: r2(revenue),
        collected: r2(num(collectedMonth._sum.amount)),
        target: r2(revenueTarget),
        achievement_pct: achievementPct(revenue, revenueTarget),
        conversion_target: convTarget,
        conversions: convMonth,
      },
      tasks: { overdue, due_today: dueToday, escalated, up_next: dueSoon },
      activity_today: { calls: callsToday, meetings: meetingsToday },
      leaderboard: topSales.map((t) => ({
        user_id: t.user_id,
        user_name: names.get(t.user_id) ?? t.user_id,
        sales: t._count._all,
        revenue: r2(num(t._sum.amount)),
      })),
      lead_sources_this_month: bySource
        .map((s) => ({
          source: s.source_id
            ? (sourceNames.get(s.source_id) ?? 'Unknown')
            : '(no source)',
          leads: s._count._all,
        }))
        .sort((a, b) => b.leads - a.leads),
      recent_leads: recent.map((l) => ({
        lead_id: l.lead_id,
        lead_no: l.lead_no,
        name: l.name,
        stage: l.stage.name,
        stage_color: l.stage.color,
        priority: l.priority,
        assigned_name: l.assigned_to
          ? (names.get(l.assigned_to) ?? null)
          : null,
        created_at: l.created_at,
      })),
    };
  }

  async notificationsFor(actor: CrmPlatformUser, q: NotificationQueryDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const r = await this.notifications.list(actor.institute_id, {
      recipients: recipientsOf(actor, this.core.isAdmin(actor)),
      unread: q.unread,
      skip,
      take,
    });
    return {
      data: r.rows,
      pagination: buildMeta(r.total, page, limit),
      unread: r.unread,
    };
  }

  async markRead(actor: CrmPlatformUser, dto: MarkReadDto) {
    const marked = await this.notifications.markRead(
      actor.institute_id,
      recipientsOf(actor, this.core.isAdmin(actor)),
      dto.ids,
    );
    return { marked };
  }
}

@ApiTags('Sales CRM / Dashboard')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(CrmJwtGuard, CrmPermissionsGuard))
@Controller('api/sales-crm')
export class CrmDashboardController {
  constructor(private readonly svc: CrmDashboardService) {}

  @Get('dashboard')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @RequirePlatformPermission('erp.sales.dashboard.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Sales dashboard: pipeline, forecast, revenue vs target, follow-ups, leaderboard',
  })
  dashboard(@CrmUser() u: CrmPlatformUser) {
    return this.svc.overview(u);
  }

  @Get('notifications')
  @RequirePermission({ resource: 'notifications', action: 'read' })
  @RequirePlatformPermission('erp.sales.notification.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'My reminders, assignments and escalation notices' })
  notifications(
    @CrmUser() u: CrmPlatformUser,
    @Query() q: NotificationQueryDto,
  ) {
    return this.svc.notificationsFor(u, q);
  }

  @Post('notifications/read')
  @RequirePermission({ resource: 'notifications', action: 'read' })
  @RequirePlatformPermission('erp.sales.notification.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Mark notifications read (all, or the given ids)' })
  read(@CrmUser() u: CrmPlatformUser, @Body() dto: MarkReadDto) {
    return this.svc.markRead(u, dto);
  }
}
