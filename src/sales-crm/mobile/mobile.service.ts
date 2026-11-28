import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { plainToInstance, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
  validate,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { CrmJwtGuard } from '../auth/crm-jwt.guard';
import { CrmPermissionsGuard } from '../auth/crm-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { CrmUser } from '../auth/crm-user.decorator';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { CrmAccessService } from '../common/crm-access.service';
import { CrmCoreService } from '../common/crm-core.service';
import {
  CALL_OUTCOMES,
  achievementPct,
  num,
  r2,
  omit,
} from '../common/crm-logic';
import {
  dateOnly,
  dayRange,
  localYmd,
  monthRange,
} from '../common/crm-time.util';
import { CrmNotificationService } from '../common/crm-notification.service';
import {
  CrmActivitiesService,
  CreateActivityDto,
} from '../activities/activities.service';
import { CreateTaskDto, CrmTasksService } from '../activities/tasks.service';
import {
  CreateLeadDto,
  CrmLeadsService,
  MoveStageDto,
  presentLead,
} from '../leads/leads.service';
import { CrmSetupService } from '../setup/setup.service';
import { recipientsOf } from '../dashboard/dashboard.service';
import {
  CrmDutyService,
  DutyStartDto,
  DutyStopDto,
} from '../field/duty.service';
import {
  CheckInDto,
  CheckOutDto,
  CrmVisitsService,
} from '../field/visits.service';

const ITEM_TYPES = [
  'lead',
  'activity',
  'task',
  'task_complete',
  'lead_stage',
  'duty_start',
  'duty_stop',
  'visit_checkin',
  'visit_checkout',
] as const;

export class PullQueryDto {
  /** ISO timestamp of the previous pull (`server_time` it returned). Omit for a full download. */
  @IsOptional() @IsDateString() since?: string;
  @IsOptional() @IsInt() @Min(1) @Max(1000) limit?: number;
}

export class SyncItemDto {
  /** The device-generated id that makes a retried upload harmless. */
  @IsString() @MaxLength(80) client_uuid: string;
  @IsIn(ITEM_TYPES as readonly string[]) type: (typeof ITEM_TYPES)[number];
  @IsObject() data: Record<string, unknown>;
}

export class PushDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SyncItemDto)
  items: SyncItemDto[];
}

interface ItemResult {
  client_uuid: string;
  type: string;
  status: 'created' | 'duplicate' | 'completed' | 'updated' | 'error';
  id?: number;
  code?: string;
  message?: string;
  details?: unknown;
}

/**
 * Back-end of the Salesperson Mobile App. It is the same CRM underneath — the app signs in with
 * `POST /auth/login { client: "mobile" }` — plus three conveniences for a phone on a bad network:
 *  - `GET /mobile/home`: one call for the "my day" screen,
 *  - `GET /mobile/sync/pull`: incremental download of my leads and tasks (+ lookups) for offline use,
 *  - `POST /mobile/sync/push`: upload of things done offline; every item carries a `client_uuid`
 *    so retrying after a dropped connection never creates anything twice.
 */
@Injectable()
export class CrmMobileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly access: CrmAccessService,
    private readonly leads: CrmLeadsService,
    private readonly activities: CrmActivitiesService,
    private readonly tasks: CrmTasksService,
    private readonly setup: CrmSetupService,
    private readonly notifications: CrmNotificationService,
    private readonly duty: CrmDutyService,
    private readonly visits: CrmVisitsService,
  ) {}

  async home(actor: CrmPlatformUser) {
    const inst = actor.institute_id;
    const me = actor.eddva_user_id;
    const settings = await this.core.settings(inst);
    const tz = settings.timezone;
    const now = new Date();
    const todayYmd = localYmd(now, tz);
    const day = dayRange(todayYmd, tz);
    const y = Number(todayYmd.slice(0, 4));
    const m = Number(todayYmd.slice(5, 7));
    const month = monthRange(y, m, tz);
    const [
      profile,
      due,
      overdueCount,
      recent,
      target,
      revenue,
      converted,
      newLeads,
      calls,
      meetings,
      unread,
      branch,
    ] = await Promise.all([
      this.core.profileOf(inst, me),
      this.prisma.crmTask.findMany({
        where: {
          institute_id: inst,
          assigned_to: me,
          status: 'pending',
          due_at: { lt: day.end },
        },
        include: {
          lead: {
            select: { lead_id: true, lead_no: true, name: true, phone: true },
          },
        },
        orderBy: { due_at: 'asc' },
        take: 50,
      }),
      this.prisma.crmTask.count({
        where: {
          institute_id: inst,
          assigned_to: me,
          status: 'pending',
          due_at: { lt: now },
        },
      }),
      this.prisma.crmLead.findMany({
        where: {
          institute_id: inst,
          assigned_to: me,
          archived_at: null,
          status: { in: ['open', 'on_hold'] },
        },
        include: {
          stage: {
            select: {
              stage_id: true,
              name: true,
              kind: true,
              color: true,
              probability: true,
            },
          },
          source: { select: { source_id: true, name: true } },
          category: { select: { category_id: true, name: true, color: true } },
          branch: { select: { branch_id: true, name: true } },
        },
        orderBy: { updated_at: 'desc' },
        take: 10,
      }),
      this.prisma.crmTarget.findFirst({
        where: {
          institute_id: inst,
          user_id: me,
          period: 'month',
          year: y,
          month: m,
        },
      }),
      this.prisma.crmSale.aggregate({
        where: {
          institute_id: inst,
          user_id: me,
          status: 'active',
          sale_date: { gte: dateOnly(month.from), lte: dateOnly(month.to) },
        },
        _sum: { amount: true },
      }),
      this.prisma.crmLead.count({
        where: {
          institute_id: inst,
          assigned_to: me,
          converted_at: { gte: month.start, lt: month.end },
        },
      }),
      this.prisma.crmLead.count({
        where: {
          institute_id: inst,
          assigned_to: me,
          created_at: { gte: month.start, lt: month.end },
        },
      }),
      this.prisma.crmActivity.count({
        where: {
          institute_id: inst,
          user_id: me,
          type: 'call',
          occurred_at: { gte: month.start, lt: month.end },
        },
      }),
      this.prisma.crmActivity.count({
        where: {
          institute_id: inst,
          user_id: me,
          type: { in: ['meeting', 'visit', 'demo'] },
          occurred_at: { gte: month.start, lt: month.end },
        },
      }),
      this.notifications.unreadCount(
        inst,
        recipientsOf(actor, this.core.isAdmin(actor)),
      ),
      Promise.resolve(null),
    ]);
    void branch;
    const names = await this.core.userNames(inst, [me]);
    const tasks = due.map((t) => ({ ...t, is_overdue: t.due_at < now }));
    const rev = num(revenue._sum.amount);
    const revT = num(target?.revenue_target);
    return {
      server_time: now.toISOString(),
      timezone: tz,
      user: {
        eddva_user_id: me,
        name: names.get(me) ?? actor.user_name,
        branch_id: profile?.branch_id ?? null,
        manager_user_id: profile?.manager_user_id ?? null,
      },
      counters: {
        overdue: overdueCount,
        due_today: tasks.filter((t) => !t.is_overdue).length,
        unread_notifications: unread,
      },
      today: tasks,
      month: {
        label: `${month.from.slice(0, 7)}`,
        revenue: {
          actual: r2(rev),
          target: r2(revT),
          pct: achievementPct(rev, revT),
        },
        conversions: {
          actual: converted,
          target: target?.conversion_target ?? 0,
          pct: achievementPct(converted, target?.conversion_target ?? 0),
        },
        leads: {
          actual: newLeads,
          target: target?.lead_target ?? 0,
          pct: achievementPct(newLeads, target?.lead_target ?? 0),
        },
        calls: {
          actual: calls,
          target: target?.call_target ?? 0,
          pct: achievementPct(calls, target?.call_target ?? 0),
        },
        meetings: {
          actual: meetings,
          target: target?.meeting_target ?? 0,
          pct: achievementPct(meetings, target?.meeting_target ?? 0),
        },
      },
      recent_leads: recent.map((l) => presentLead(l, names)),
    };
  }

  /** Incremental download for offline use: my leads and tasks changed since the last pull. */
  async pull(actor: CrmPlatformUser, q: PullQueryDto) {
    const inst = actor.institute_id;
    const me = actor.eddva_user_id;
    const since = q.since ? new Date(q.since) : null;
    const limit = q.limit ?? 500;
    const serverTime = new Date();
    const mine: Prisma.CrmLeadWhereInput = {
      institute_id: inst,
      OR: [{ assigned_to: me }, { assigned_to: null, created_by: me }],
    };
    const [leads, tasks, activeIds, activeTaskIds] = await Promise.all([
      this.prisma.crmLead.findMany({
        where: {
          ...mine,
          ...(since
            ? { updated_at: { gt: since } }
            : { archived_at: null, status: { in: ['open', 'on_hold'] } }),
        },
        include: {
          stage: {
            select: {
              stage_id: true,
              name: true,
              kind: true,
              color: true,
              probability: true,
            },
          },
          source: { select: { source_id: true, name: true } },
          category: { select: { category_id: true, name: true, color: true } },
          branch: { select: { branch_id: true, name: true } },
        },
        orderBy: { updated_at: 'asc' },
        take: limit,
      }),
      this.prisma.crmTask.findMany({
        where: {
          institute_id: inst,
          assigned_to: me,
          ...(since ? { updated_at: { gt: since } } : { status: 'pending' }),
        },
        include: {
          lead: {
            select: { lead_id: true, lead_no: true, name: true, phone: true },
          },
        },
        orderBy: { updated_at: 'asc' },
        take: limit,
      }),
      this.prisma.crmLead.findMany({
        where: {
          ...mine,
          archived_at: null,
          status: { in: ['open', 'on_hold'] },
        },
        select: { lead_id: true },
      }),
      this.prisma.crmTask.findMany({
        where: { institute_id: inst, assigned_to: me, status: 'pending' },
        select: { task_id: true },
      }),
    ]);
    const names = await this.core.userNames(inst, [me]);
    const contactsByLead = await this.prisma.crmContact.findMany({
      where: {
        institute_id: inst,
        lead_id: { in: leads.map((l) => l.lead_id) },
      },
      orderBy: [{ is_primary: 'desc' }, { contact_id: 'asc' }],
    });
    const cBy = new Map<number, typeof contactsByLead>();
    for (const c of contactsByLead) {
      const list = cBy.get(c.lead_id as number) ?? [];
      list.push(c);
      cBy.set(c.lead_id as number, list);
    }
    const lookups = since
      ? undefined
      : {
          stages: (await this.setup.listStages(inst, false)).map((s) =>
            omit(s, 'lead_count'),
          ),
          sources: (await this.setup.listSources(inst))
            .filter((s) => s.is_active)
            .map((s) => omit(s, 'lead_count')),
          categories: (await this.setup.listCategories(inst))
            .filter((c) => c.is_active)
            .map((c) => omit(c, 'lead_count')),
          call_outcomes: CALL_OUTCOMES,
        };
    return {
      server_time: serverTime.toISOString(),
      full: !since,
      // When these hit `limit`, call again with since = the last item's updated_at.
      has_more: leads.length >= limit || tasks.length >= limit,
      leads: leads.map((l) => ({
        ...presentLead(l, names),
        updated_at: l.updated_at,
        contacts: cBy.get(l.lead_id) ?? [],
      })),
      tasks,
      /** Anything on the device that is not listed here has been reassigned, closed or archived — drop it. */
      active_lead_ids: activeIds.map((l) => l.lead_id),
      active_task_ids: activeTaskIds.map((t) => t.task_id),
      /** Saved client locations of every active lead (always complete, so a moved one is not missed). */
      sites: await this.visits.sitesForLeads(
        inst,
        activeIds.map((l) => l.lead_id),
      ),
      lookups,
    };
  }

  /** Applies things the app did offline, one by one, reporting a result for each. */
  async push(actor: CrmPlatformUser, dto: PushDto) {
    const results: ItemResult[] = [];
    for (const item of dto.items) {
      results.push(await this.applyItem(actor, item));
    }
    return {
      server_time: new Date().toISOString(),
      applied: results.filter((r) => r.status !== 'error').length,
      failed: results.filter((r) => r.status === 'error').length,
      results,
    };
  }

  private async applyItem(
    actor: CrmPlatformUser,
    item: SyncItemDto,
  ): Promise<ItemResult> {
    const base = { client_uuid: item.client_uuid, type: item.type };
    try {
      switch (item.type) {
        case 'lead': {
          await this.access.assertPermission(actor, 'leads', 'create');
          const r = (await this.leads.create(actor, {
            ...(item.data as unknown as CreateLeadDto),
            client_uuid: item.client_uuid,
          })) as { lead_id: number; replayed?: boolean };
          return {
            ...base,
            status: r.replayed ? 'duplicate' : 'created',
            id: r.lead_id,
          };
        }
        case 'activity': {
          await this.access.assertPermission(actor, 'activities', 'create');
          const r = (await this.activities.create(actor, {
            ...(item.data as unknown as CreateActivityDto),
            client_uuid: item.client_uuid,
          })) as { activity_id: number; replayed?: boolean };
          return {
            ...base,
            status: r.replayed ? 'duplicate' : 'created',
            id: r.activity_id,
          };
        }
        case 'task': {
          await this.access.assertPermission(actor, 'tasks', 'create');
          const r = (await this.tasks.create(actor, {
            ...(item.data as unknown as CreateTaskDto),
            client_uuid: item.client_uuid,
          })) as { task_id: number; replayed?: boolean };
          return {
            ...base,
            status: r.replayed ? 'duplicate' : 'created',
            id: r.task_id,
          };
        }
        case 'task_complete': {
          await this.access.assertPermission(actor, 'tasks', 'complete');
          const { task_id, ...rest } = item.data as {
            task_id?: number;
          } & Record<string, unknown>;
          if (typeof task_id !== 'number')
            return {
              ...base,
              status: 'error',
              code: 'INVALID_ITEM',
              message: 'data.task_id is required',
            };
          try {
            await this.tasks.complete(actor, task_id, rest);
            return { ...base, status: 'completed', id: task_id };
          } catch (err) {
            // Completed on another device (or earlier, before the connection dropped): treat as done.
            if (this.codeOf(err) === 'TASK_NOT_PENDING')
              return { ...base, status: 'duplicate', id: task_id };
            throw err;
          }
        }
        case 'duty_start': {
          await this.access.assertPermission(actor, 'field_location', 'share');
          const r = (await this.duty.start(actor, {
            ...(await this.checked(DutyStartDto, item.data)),
            client_uuid: item.client_uuid,
          })) as { session_id: number; replayed?: boolean };
          return {
            ...base,
            status: r.replayed ? 'duplicate' : 'created',
            id: r.session_id,
          };
        }
        case 'duty_stop': {
          const r = await this.duty.stop(
            actor,
            await this.checked(DutyStopDto, item.data),
          );
          return { ...base, status: r.stopped ? 'updated' : 'duplicate' };
        }
        case 'visit_checkin': {
          await this.access.assertPermission(actor, 'field_visits', 'create');
          const r = (await this.visits.checkIn(actor, {
            ...(await this.checked(CheckInDto, item.data)),
            client_uuid: item.client_uuid,
          })) as { visit_id: number; replayed?: boolean };
          return {
            ...base,
            status: r.replayed ? 'duplicate' : 'created',
            id: r.visit_id,
          };
        }
        case 'visit_checkout': {
          await this.access.assertPermission(actor, 'field_visits', 'create');
          const { visit_ref, ...rest } = item.data as {
            visit_ref?: unknown;
          } & Record<string, unknown>;
          if (typeof visit_ref !== 'string' && typeof visit_ref !== 'number')
            return {
              ...base,
              status: 'error',
              code: 'INVALID_ITEM',
              message: 'data.visit_ref is required',
            };
          try {
            const r = await this.visits.checkOut(
              actor,
              String(visit_ref),
              await this.checked(CheckOutDto, rest),
            );
            return { ...base, status: 'completed', id: r.visit_id };
          } catch (err) {
            if (this.codeOf(err) === 'VISIT_NOT_OPEN')
              return { ...base, status: 'duplicate' };
            throw err;
          }
        }
        case 'lead_stage': {
          await this.access.assertPermission(actor, 'leads', 'update');
          const { lead_id, ...rest } = item.data as {
            lead_id?: number;
          } & Record<string, unknown>;
          if (typeof lead_id !== 'number')
            return {
              ...base,
              status: 'error',
              code: 'INVALID_ITEM',
              message: 'data.lead_id is required',
            };
          try {
            await this.leads.moveStage(
              actor,
              lead_id,
              rest as unknown as MoveStageDto,
            );
            return { ...base, status: 'updated', id: lead_id };
          } catch (err) {
            if (this.codeOf(err) === 'SAME_STAGE')
              return { ...base, status: 'duplicate', id: lead_id };
            throw err;
          }
        }
      }
    } catch (err) {
      const e = err as { getResponse?: () => unknown; message?: string };
      const body =
        typeof e.getResponse === 'function'
          ? (e.getResponse() as {
              error?: string;
              message?: string | string[];
              details?: unknown;
            })
          : {};
      const message = Array.isArray(body.message)
        ? body.message.join('; ')
        : (body.message ?? e.message ?? 'Failed');
      return {
        ...base,
        status: 'error',
        code: typeof body.error === 'string' ? body.error : undefined,
        message,
        details: body.details,
      };
    }
    return {
      ...base,
      status: 'error',
      code: 'UNKNOWN_TYPE',
      message: 'Unknown item type',
    };
  }

  /**
   * Items arrive as free-form objects. Positions and times decide whether a visit is believed, so
   * they get the same validation here as on their own routes.
   */
  private async checked<T extends object>(
    type: new () => T,
    data: Record<string, unknown>,
  ): Promise<T> {
    const dto = plainToInstance(type, data, {
      enableImplicitConversion: true,
    });
    const errors = await validate(dto, { whitelist: true });
    if (errors.length) {
      throw new BadRequestException(
        errors.flatMap((e) => Object.values(e.constraints ?? {})),
      );
    }
    return dto;
  }

  private codeOf(err: unknown): string | undefined {
    const e = err as { getResponse?: () => unknown };
    const body =
      typeof e.getResponse === 'function'
        ? (e.getResponse() as { error?: string })
        : undefined;
    return body?.error;
  }
}

@ApiTags('Sales CRM / Mobile app')
@ApiBearerAuth()
@UseGuards(CrmJwtGuard, CrmPermissionsGuard)
@Controller('api/sales-crm/mobile')
export class CrmMobileController {
  constructor(private readonly svc: CrmMobileService) {}

  @Get('home')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({
    summary:
      '"My day": due and overdue follow-ups, month targets progress, recent leads',
  })
  home(@CrmUser() u: CrmPlatformUser) {
    return this.svc.home(u);
  }

  @Get('sync/pull')
  @RequirePermission({ resource: 'leads', action: 'read' })
  @ApiOperation({
    summary:
      'Download my leads / tasks changed since `since` (plus lookups on a full download) for offline use',
  })
  pull(@CrmUser() u: CrmPlatformUser, @Query() q: PullQueryDto) {
    return this.svc.pull(u, q);
  }

  @Post('sync/push')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({
    summary:
      'Upload up to 100 offline-created leads, activities, tasks, completions and stage moves; idempotent per client_uuid',
  })
  push(@CrmUser() u: CrmPlatformUser, @Body() dto: PushDto) {
    return this.svc.push(u, dto);
  }
}
