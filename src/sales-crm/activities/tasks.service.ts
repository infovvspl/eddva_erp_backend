import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { CrmAccessService } from '../common/crm-access.service';
import {
  CRM_ENTITY,
  PageQueryDto,
  isUniqueViolation,
  toBool,
  toList,
  trim,
} from '../common/crm-common';
import { CrmCoreService } from '../common/crm-core.service';
import {
  ADMIN_RECIPIENT,
  CrmNotificationService,
} from '../common/crm-notification.service';
import {
  CALL_OUTCOMES,
  clean,
  escalationLevelFor,
  remindAtFor,
} from '../common/crm-logic';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { dayRange, localYmd, spanRange } from '../common/crm-time.util';
import { CrmAuditService } from '../common/crm-audit.service';
import { CrmLeadsService } from '../leads/leads.service';
import type { CrmActor } from '../common/crm-actor';
import { CrmScopeService } from '../common/crm-scope.service';
import { CrmCustomersService } from '../leads/customers.service';

export const TASK_TYPES = [
  'follow_up',
  'call',
  'meeting',
  'reminder',
  'demo',
  'other',
] as const;
export const TASK_STATUSES = ['pending', 'completed', 'cancelled'] as const;
const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
/** A meeting without an end time is assumed to take this long when looking for clashes. */
const DEFAULT_MEETING_MINUTES = 60;

export class CreateTaskDto {
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() customer_id?: number;
  @IsOptional()
  @IsIn(TASK_TYPES as readonly string[])
  type?: (typeof TASK_TYPES)[number];
  @IsOptional() @Transform(trim) @IsString() @MaxLength(160) title?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  description?: string;
  @Transform(trim) @IsString() @IsNotEmpty() due_at: string;
  @IsOptional() @Transform(trim) @IsString() end_at?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(200) location?: string;
  @IsOptional()
  @IsIn(PRIORITIES as readonly string[])
  priority?: (typeof PRIORITIES)[number];
  @IsOptional() @Transform(trim) @IsString() assigned_to?: string;
  /** Minutes before the due time to remind the assignee (default from settings). */
  @IsOptional() @IsInt() @Min(0) @Max(10080) reminder_minutes?: number;
  @IsOptional() @Transform(toBool) @IsBoolean() no_reminder?: boolean;
  /** Book a meeting even though the assignee has another one at that time. */
  @IsOptional() @Transform(toBool) @IsBoolean() allow_overlap?: boolean;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  client_uuid?: string;
}

export class UpdateTaskDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  description?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(200) location?: string;
  @IsOptional()
  @IsIn(PRIORITIES as readonly string[])
  priority?: (typeof PRIORITIES)[number];
  @IsOptional() @IsInt() @Min(0) @Max(10080) reminder_minutes?: number;
}

export class RescheduleTaskDto {
  @Transform(trim) @IsString() @IsNotEmpty() due_at: string;
  @IsOptional() @Transform(trim) @IsString() end_at?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) reason?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() allow_overlap?: boolean;
}

export class CompleteTaskDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) note?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) outcome?: string;
  /** Log a call / meeting activity for it (default true). */
  @IsOptional() @Transform(toBool) @IsBoolean() log_activity?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(1440) duration_minutes?: number;
  @IsOptional() @IsIn(['inbound', 'outbound']) direction?:
    'inbound' | 'outbound';
  /** Schedule the next follow-up straight away. */
  @IsOptional() @Transform(trim) @IsString() next_due_at?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(160)
  next_title?: string;
}

export class CancelTaskDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) reason?: string;
}

export class ReassignTaskDto {
  @Transform(trim) @IsString() @IsNotEmpty() assigned_to: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}

export class TaskQueryDto extends PageQueryDto {
  /** A user id or `me`. */
  @IsOptional() @Transform(trim) @IsString() assigned_to?: string;
  @IsOptional()
  @Transform(toList)
  @IsIn(TASK_STATUSES as readonly string[], { each: true })
  status?: string[];
  @IsOptional()
  @Transform(toList)
  @IsIn(TASK_TYPES as readonly string[], { each: true })
  type?: string[];
  @IsOptional()
  @IsIn(['overdue', 'today', 'upcoming', 'completed', 'escalated'])
  bucket?: string;
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() customer_id?: number;
  @IsOptional() @Matches(YMD) from?: string;
  @IsOptional() @Matches(YMD) to?: string;
  @IsOptional() @IsIn(['asc', 'desc']) dir?: 'asc' | 'desc';
}

export class TaskSummaryQueryDto {
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
}

const TASK_INCLUDE = {
  lead: { select: { lead_id: true, lead_no: true, name: true, phone: true } },
  customer: { select: { customer_id: true, customer_no: true, name: true } },
} satisfies Prisma.CrmTaskInclude;

/** Follow-ups, reminders and meetings — what is PLANNED — with escalation of the overdue ones. */
@Injectable()
export class CrmTasksService {
  private readonly logger = new Logger(CrmTasksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly access: CrmAccessService,
    private readonly leads: CrmLeadsService,
    private readonly notifications: CrmNotificationService,
    private readonly audit: CrmAuditService,
    private readonly scope: CrmScopeService,
    private readonly customers: CrmCustomersService,
  ) {}

  // ── Reading ───────────────────────────────────────────────────────────────

  private async loadTask(actor: CrmPlatformUser, id: number, forWrite = false) {
    const t = await this.prisma.crmTask.findFirst({
      where: { task_id: id, institute_id: actor.institute_id },
      include: TASK_INCLUDE,
    });
    const vis = await this.core.visibility(actor);
    if (
      !t ||
      !(
        this.core.canSee(vis, t.assigned_to) ||
        this.core.canSee(vis, t.created_by)
      )
    ) {
      throw new NotFoundException(`Task #${id} not found`);
    }
    // a task has no branch of its own: it follows its lead (else its customer). One of a closed branch can be read but not changed.
    if (forWrite) await this.scope.assertWritable(actor as CrmActor, await this.branchOfTask(t));
    return t;
  }

  private async branchOfTask(t: { lead_id: number | null; customer_id: number | null }): Promise<number | null> {
    if (t.lead_id) return (await this.prisma.crmLead.findUnique({ where: { lead_id: t.lead_id }, select: { branch_id: true } }))?.branch_id ?? null;
    if (t.customer_id) return (await this.prisma.crmCustomer.findUnique({ where: { customer_id: t.customer_id }, select: { branch_id: true } }))?.branch_id ?? null;
    return null;
  }

  async get(actor: CrmPlatformUser, id: number) {
    return this.loadTask(actor, id);
  }

  async list(actor: CrmPlatformUser, q: TaskQueryDto) {
    const vis = await this.core.visibility(actor);
    const settings = await this.core.settings(actor.institute_id);
    const tz = settings.timezone;
    const { skip, take, page, limit } = parsePagination(q);
    const now = new Date();
    const assignee =
      q.assigned_to === 'me' ? actor.eddva_user_id : q.assigned_to;
    const ids = this.core.narrow(vis, assignee);
    const where: Prisma.CrmTaskWhereInput = {
      institute_id: actor.institute_id,
      ...(assignee
        ? { assigned_to: assignee }
        : ids
          ? { OR: [{ assigned_to: { in: ids } }, { created_by: { in: ids } }] }
          : {}),
      ...(q.lead_id ? { lead_id: q.lead_id } : {}),
      ...(q.customer_id ? { customer_id: q.customer_id } : {}),
      ...(q.status?.length
        ? { status: { in: q.status as Array<(typeof TASK_STATUSES)[number]> } }
        : {}),
      ...(q.type?.length
        ? { type: { in: q.type as Array<(typeof TASK_TYPES)[number]> } }
        : {}),
      ...(q.q ? { title: { contains: q.q, mode: 'insensitive' } } : {}),
    };
    if (q.bucket === 'overdue') {
      where.status = 'pending';
      where.due_at = { lt: now };
    } else if (q.bucket === 'today') {
      const d = dayRange(localYmd(now, tz), tz);
      where.status = 'pending';
      where.due_at = { gte: d.start, lt: d.end };
    } else if (q.bucket === 'upcoming') {
      where.status = 'pending';
      where.due_at = { gte: now };
    } else if (q.bucket === 'completed') {
      where.status = 'completed';
    } else if (q.bucket === 'escalated') {
      where.status = 'pending';
      where.escalation_level = { gt: 0 };
    }
    if (q.from || q.to) {
      const r = spanRange(q.from ?? '1970-01-01', q.to ?? '2999-12-31', tz);
      where.due_at = {
        ...(where.due_at as object | undefined),
        ...(q.from ? { gte: r.start } : {}),
        ...(q.to ? { lt: r.end } : {}),
      };
    }
    const dir = q.dir ?? (q.bucket === 'completed' ? 'desc' : 'asc');
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.crmTask.findMany({
        where,
        include: TASK_INCLUDE,
        orderBy: [{ due_at: dir }, { task_id: dir }],
        skip,
        take,
      }),
      this.prisma.crmTask.count({ where }),
    ]);
    return {
      data: rows.map((t) => ({
        ...t,
        is_overdue: t.status === 'pending' && t.due_at < now,
      })),
      pagination: buildMeta(total, page, limit),
    };
  }

  /** Counters for the "pending activities" widgets — one person's, or the visible team's. */
  async summary(actor: CrmPlatformUser, q: TaskSummaryQueryDto) {
    const vis = await this.core.visibility(actor);
    const settings = await this.core.settings(actor.institute_id);
    const tz = settings.timezone;
    const userId = q.user_id === 'me' ? actor.eddva_user_id : q.user_id;
    const ids = this.core.narrow(vis, userId);
    const now = new Date();
    const today = dayRange(localYmd(now, tz), tz);
    const week = new Date(today.end.getTime() + 6 * 86400000);
    const base: Prisma.CrmTaskWhereInput = {
      institute_id: actor.institute_id,
      ...(ids ? { assigned_to: { in: ids } } : {}),
    };
    const pending = { ...base, status: 'pending' as const };
    const [overdue, dueToday, upcoming, escalated, doneToday, byPerson] =
      await Promise.all([
        this.prisma.crmTask.count({
          where: { ...pending, due_at: { lt: now } },
        }),
        this.prisma.crmTask.count({
          where: { ...pending, due_at: { gte: today.start, lt: today.end } },
        }),
        this.prisma.crmTask.count({
          where: { ...pending, due_at: { gte: today.end, lt: week } },
        }),
        this.prisma.crmTask.count({
          where: { ...pending, escalation_level: { gt: 0 } },
        }),
        this.prisma.crmTask.count({
          where: {
            ...base,
            status: 'completed',
            completed_at: { gte: today.start, lt: today.end },
          },
        }),
        this.prisma.crmTask.groupBy({
          by: ['assigned_to'],
          where: { ...pending, due_at: { lt: now } },
          _count: { _all: true },
        }),
      ]);
    const names = await this.core.userNames(
      actor.institute_id,
      byPerson.map((b) => b.assigned_to),
    );
    return {
      overdue,
      due_today: dueToday,
      upcoming_7_days: upcoming,
      escalated,
      completed_today: doneToday,
      overdue_by_person: byPerson
        .map((b) => ({
          user_id: b.assigned_to,
          user_name: names.get(b.assigned_to) ?? b.assigned_to,
          overdue: b._count._all,
        }))
        .sort((a, b) => b.overdue - a.overdue),
    };
  }

  // ── Writing ───────────────────────────────────────────────────────────────

  async create(actor: CrmPlatformUser, dto: CreateTaskDto) {
    const inst = actor.institute_id;
    const settings = await this.core.settings(inst);
    if (dto.client_uuid) {
      const existing = await this.prisma.crmTask.findFirst({
        where: { institute_id: inst, client_uuid: dto.client_uuid },
        include: TASK_INCLUDE,
      });
      if (existing) return { ...existing, replayed: true };
    }
    const type = dto.type ?? 'follow_up';
    const dueAt = this.parseInstant(dto.due_at, 'due_at');
    const endAt = dto.end_at ? this.parseInstant(dto.end_at, 'end_at') : null;
    if (endAt && endAt < dueAt) {
      throw new BusinessException(
        'INVALID_WINDOW',
        'The end time cannot be before the start time',
      );
    }
    if (endAt && type !== 'meeting' && type !== 'demo') {
      throw new BusinessException(
        'INVALID_WINDOW',
        'Only meetings and demos have an end time',
      );
    }
    if (!dto.client_uuid && dueAt.getTime() < Date.now() - 86400000) {
      throw new BusinessException(
        'PAST_DUE',
        'The due date is more than a day in the past',
      );
    }
    if (
      !dto.lead_id &&
      !dto.customer_id &&
      (type === 'follow_up' || type === 'meeting' || type === 'demo')
    ) {
      throw new BusinessException(
        'INVALID_TASK',
        'Choose the lead or customer this is for',
      );
    }
    let lead: Awaited<ReturnType<CrmLeadsService['loadLead']>> | null = null;
    if (dto.lead_id) {
      lead = await this.leads.loadLead(actor, dto.lead_id, undefined, true);
      if (lead.archived_at)
        throw new BusinessException('LEAD_ARCHIVED', 'This lead is archived');
      if (lead.status === 'lost') {
        throw new BusinessException(
          'LEAD_CLOSED',
          'This lead is lost. Reopen it to schedule more follow-ups.',
          undefined,
          409,
        );
      }
    }
    const customerId = dto.customer_id ?? lead?.customer_id ?? null;
    if (dto.customer_id) {
      // the customer must be one the caller may see (and change): another branch's customer is not found
      await this.customers.loadCustomer(actor, dto.customer_id, true);
    }
    // Who does it: default the lead's owner, else the person creating it.
    const assigneeId =
      dto.assigned_to ?? lead?.assigned_to ?? actor.eddva_user_id;
    let assigneeName = actor.user_name;
    if (assigneeId !== actor.eddva_user_id) {
      await this.access.assertPermission(actor, 'tasks', 'assign');
      assigneeName = (await this.core.requireSalesperson(inst, assigneeId, actor as CrmActor))
        .user_name;
    } else if (!this.core.isAdmin(actor)) {
      assigneeName = (await this.core.requireSalesperson(inst, assigneeId, actor as CrmActor))
        .user_name;
    }
    if (type === 'meeting' && !dto.allow_overlap) {
      await this.assertNoClash(inst, assigneeId, dueAt, endAt, null);
    }
    const reminder = dto.no_reminder
      ? null
      : (dto.reminder_minutes ?? settings.default_reminder_minutes);
    const title = clean(dto.title) ?? this.defaultTitle(type, lead?.name);
    let created: Prisma.CrmTaskGetPayload<{ include: typeof TASK_INCLUDE }>;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const t = await tx.crmTask.create({
          data: {
            institute_id: inst,
            lead_id: lead?.lead_id ?? null,
            customer_id: customerId,
            type,
            title,
            description: clean(dto.description),
            due_at: dueAt,
            end_at: endAt,
            location: clean(dto.location),
            priority: dto.priority ?? lead?.priority ?? 'medium',
            assigned_to: assigneeId,
            assigned_to_name: assigneeName,
            reminder_minutes: reminder,
            remind_at: remindAtFor(dueAt, reminder),
            client_uuid: clean(dto.client_uuid),
            created_by: actor.eddva_user_id,
            created_by_name: actor.user_name,
          },
          include: TASK_INCLUDE,
        });
        if (lead) {
          await this.leads.hist(
            tx,
            actor,
            lead.lead_id,
            'task_created',
            null,
            t.type,
            `${title} — due ${dueAt.toISOString()}`,
          );
          await this.core.refreshLeadFollowUp(tx, lead.lead_id);
        }
        return t;
      });
    } catch (err) {
      if (isUniqueViolation(err) && dto.client_uuid) {
        const again = await this.prisma.crmTask.findFirst({
          where: { institute_id: inst, client_uuid: dto.client_uuid },
          include: TASK_INCLUDE,
        });
        if (again) return { ...again, replayed: true };
      }
      throw err;
    }
    if (assigneeId !== actor.eddva_user_id) {
      await this.notifications.notify(
        {
          instituteId: inst,
          entityType: CRM_ENTITY.TASK,
          entityId: created.task_id,
          eventType: 'task_assigned',
          message: `${actor.user_name} assigned you: ${title}`,
        },
        assigneeId,
      );
    }
    return created;
  }

  async update(actor: CrmPlatformUser, id: number, dto: UpdateTaskDto) {
    const t = await this.loadTask(actor, id, true);
    this.assertPending(t);
    return this.prisma.crmTask.update({
      where: { task_id: id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title } : {}),
        ...(dto.description !== undefined
          ? { description: clean(dto.description) }
          : {}),
        ...(dto.location !== undefined
          ? { location: clean(dto.location) }
          : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dto.reminder_minutes !== undefined
          ? {
              reminder_minutes: dto.reminder_minutes,
              remind_at: remindAtFor(t.due_at, dto.reminder_minutes),
              reminder_sent_at: null,
            }
          : {}),
      },
      include: TASK_INCLUDE,
    });
  }

  async reschedule(actor: CrmPlatformUser, id: number, dto: RescheduleTaskDto) {
    const t = await this.loadTask(actor, id, true);
    this.assertPending(t);
    const dueAt = this.parseInstant(dto.due_at, 'due_at');
    const endAt = dto.end_at ? this.parseInstant(dto.end_at, 'end_at') : null;
    if (endAt && endAt < dueAt)
      throw new BusinessException(
        'INVALID_WINDOW',
        'The end time cannot be before the start time',
      );
    if (dueAt.getTime() < Date.now() - 300000) {
      throw new BusinessException(
        'PAST_DUE',
        'Choose a time in the future to reschedule to',
      );
    }
    if (t.type === 'meeting' && !dto.allow_overlap) {
      await this.assertNoClash(
        actor.institute_id,
        t.assigned_to,
        dueAt,
        endAt,
        id,
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const u = await tx.crmTask.update({
        where: { task_id: id },
        data: {
          due_at: dueAt,
          end_at: endAt,
          // Starting over: the reminder and the escalation clock restart with the new time.
          remind_at: remindAtFor(dueAt, t.reminder_minutes),
          reminder_sent_at: null,
          escalation_level: 0,
          escalated_at: null,
          escalated_to: null,
        },
        include: TASK_INCLUDE,
      });
      if (t.lead_id) {
        await this.leads.hist(
          tx,
          actor,
          t.lead_id,
          'task_rescheduled',
          t.due_at.toISOString(),
          dueAt.toISOString(),
          [t.title, dto.reason].filter(Boolean).join(' — '),
        );
        await this.core.refreshLeadFollowUp(tx, t.lead_id);
      }
      return u;
    });
    return updated;
  }

  async reassign(actor: CrmPlatformUser, id: number, dto: ReassignTaskDto) {
    const t = await this.loadTask(actor, id, true);
    this.assertPending(t);
    const to = await this.core.requireSalesperson(
      actor.institute_id,
      dto.assigned_to,
      actor as CrmActor,
    );
    if (to.eddva_user_id === t.assigned_to) {
      throw new BusinessException(
        'ALREADY_ASSIGNED',
        'The task is already with that person',
      );
    }
    const updated = await this.prisma.crmTask.update({
      where: { task_id: id },
      data: {
        assigned_to: to.eddva_user_id,
        assigned_to_name: to.user_name,
        escalation_level: 0,
        escalated_at: null,
        escalated_to: null,
      },
      include: TASK_INCLUDE,
    });
    await this.notifications.notify(
      {
        instituteId: actor.institute_id,
        entityType: CRM_ENTITY.TASK,
        entityId: id,
        eventType: 'task_assigned',
        message: `${actor.user_name} assigned you: ${t.title}`,
      },
      to.eddva_user_id,
    );
    return updated;
  }

  async complete(actor: CrmPlatformUser, id: number, dto: CompleteTaskDto) {
    const t = await this.loadTask(actor, id, true);
    this.assertPending(t);
    if (
      dto.outcome &&
      (t.type === 'call' || t.type === 'follow_up') &&
      dto.log_activity !== false
    ) {
      // Outcomes for calls are a fixed list so the call reports stay meaningful.
      const isCallish = t.type === 'call';
      if (
        isCallish &&
        !(CALL_OUTCOMES as readonly string[]).includes(dto.outcome)
      ) {
        throw new BusinessException(
          'INVALID_OUTCOME',
          `A call outcome must be one of: ${CALL_OUTCOMES.join(', ')}`,
        );
      }
    }
    const now = new Date();
    const logActivity = dto.log_activity !== false && t.type !== 'reminder';
    const activityType =
      t.type === 'call' || t.type === 'follow_up'
        ? 'call'
        : t.type === 'meeting'
          ? 'meeting'
          : t.type === 'demo'
            ? 'demo'
            : 'note';
    const profile = await this.core.profileOf(
      actor.institute_id,
      actor.eddva_user_id,
    );
    const done = await this.prisma.$transaction(async (tx) => {
      // Atomic claim: a second tap / retried sync completes nothing.
      const claimed = await tx.crmTask.updateMany({
        where: { task_id: id, status: 'pending' },
        data: {
          status: 'completed',
          completed_at: now,
          completion_note: clean(dto.note),
          outcome: clean(dto.outcome),
        },
      });
      if (claimed.count === 0) {
        throw new BusinessException(
          'TASK_NOT_PENDING',
          'This task was already completed or cancelled',
          undefined,
          409,
        );
      }
      if (logActivity) {
        await tx.crmActivity.create({
          data: {
            institute_id: actor.institute_id,
            lead_id: t.lead_id,
            customer_id: t.customer_id,
            task_id: id,
            type: activityType,
            direction:
              activityType === 'call' ? (dto.direction ?? 'outbound') : null,
            subject: t.title,
            notes: clean(dto.note),
            outcome: clean(dto.outcome),
            duration_minutes: dto.duration_minutes ?? null,
            location: t.location,
            occurred_at: now,
            user_id: actor.eddva_user_id,
            user_name: actor.user_name,
            branch_id: (actor as CrmActor).platform ? await this.branchOfTask(t) : (profile?.branch_id ?? null),
          },
        });
      }
      if (t.lead_id) {
        await this.leads.hist(
          tx,
          actor,
          t.lead_id,
          'task_completed',
          null,
          t.type,
          [t.title, dto.outcome, dto.note].filter(Boolean).join(' — '),
        );
        await this.core.touchLead(tx, t.lead_id, now);
        await this.core.refreshLeadFollowUp(tx, t.lead_id);
      }
      return tx.crmTask.findUniqueOrThrow({
        where: { task_id: id },
        include: TASK_INCLUDE,
      });
    });
    let next: unknown = null;
    if (dto.next_due_at) {
      next = await this.create(actor, {
        lead_id: t.lead_id ?? undefined,
        customer_id: t.customer_id ?? undefined,
        type: t.type === 'reminder' ? 'follow_up' : t.type,
        title: dto.next_title ?? t.title,
        due_at: dto.next_due_at,
        assigned_to:
          t.assigned_to !== actor.eddva_user_id ? t.assigned_to : undefined,
      });
    }
    return { ...done, next_task: next };
  }

  async cancel(actor: CrmPlatformUser, id: number, dto: CancelTaskDto) {
    const t = await this.loadTask(actor, id, true);
    this.assertPending(t);
    await this.prisma.$transaction(async (tx) => {
      await tx.crmTask.update({
        where: { task_id: id },
        data: { status: 'cancelled', cancel_reason: clean(dto.reason) },
      });
      if (t.lead_id) {
        await this.leads.hist(
          tx,
          actor,
          t.lead_id,
          'task_cancelled',
          null,
          t.type,
          [t.title, dto.reason].filter(Boolean).join(' — '),
        );
        await this.core.refreshLeadFollowUp(tx, t.lead_id);
      }
    });
    return { task_id: id, status: 'cancelled' };
  }

  /** Push an overdue task up one level by hand (manager → administrators). */
  async escalate(actor: CrmPlatformUser, id: number) {
    const t = await this.loadTask(actor, id, true);
    this.assertPending(t);
    if (t.escalation_level >= 2) {
      throw new BusinessException(
        'ALREADY_ESCALATED',
        'This task has already reached the highest escalation level',
      );
    }
    await this.applyEscalation(t, (t.escalation_level + 1) as 1 | 2, actor);
    return this.prisma.crmTask.findUniqueOrThrow({
      where: { task_id: id },
      include: TASK_INCLUDE,
    });
  }

  // ── Background work ───────────────────────────────────────────────────────

  /** Escalates every overdue pending task to the level its age calls for. Safe to run repeatedly. */
  async processEscalations(
    now = new Date(),
    instituteId?: string,
  ): Promise<{ escalated: number }> {
    let escalated = 0;
    const settingsRows = await this.prisma.crmSetting.findMany({
      where: instituteId ? { institute_id: instituteId } : {},
    });
    for (const s of settingsRows) {
      const cutoff = new Date(now.getTime() - s.escalation_l1_hours * 3600000);
      const tasks = await this.prisma.crmTask.findMany({
        where: {
          institute_id: s.institute_id,
          status: 'pending',
          type: { not: 'reminder' },
          escalation_level: { lt: 2 },
          due_at: { lt: cutoff },
        },
        include: TASK_INCLUDE,
        orderBy: { due_at: 'asc' },
        take: 500,
      });
      for (const t of tasks) {
        const target = escalationLevelFor(
          t.due_at,
          now,
          s.escalation_l1_hours,
          s.escalation_l2_hours,
        );
        if (target > t.escalation_level) {
          try {
            await this.applyEscalation(t, target as 1 | 2, null);
            escalated += 1;
          } catch (err) {
            this.logger.error(
              `Escalating task ${t.task_id} failed`,
              err as Error,
            );
          }
        }
      }
    }
    return { escalated };
  }

  private async applyEscalation(
    t: Prisma.CrmTaskGetPayload<{ include: typeof TASK_INCLUDE }>,
    level: 1 | 2,
    actor: CrmPlatformUser | null,
  ) {
    const manager =
      level === 1
        ? await this.core.managerOf(t.institute_id, t.assigned_to)
        : null;
    const to = level === 1 ? (manager ?? ADMIN_RECIPIENT) : ADMIN_RECIPIENT;
    const claimed = await this.prisma.crmTask.updateMany({
      where: {
        task_id: t.task_id,
        status: 'pending',
        escalation_level: { lt: level },
      },
      data: {
        escalation_level: level,
        escalated_at: new Date(),
        escalated_to: to,
      },
    });
    if (claimed.count === 0) return;
    if (t.lead_id) {
      await this.leads.hist(
        this.prisma,
        actor,
        t.lead_id,
        'follow_up_escalated',
        null,
        level === 1 ? 'manager' : 'administrators',
        `${t.title} (assigned to ${t.assigned_to_name}) is overdue`,
        t.institute_id,
      );
    }
    const who = t.lead?.name ? ` for ${t.lead.name}` : '';
    const message = `Overdue follow-up${who}: "${t.title}" (${t.assigned_to_name}) was due ${t.due_at.toISOString().slice(0, 16).replace('T', ' ')} UTC — escalated to ${level === 1 ? 'the manager' : 'the administrators'}`;
    const base = {
      instituteId: t.institute_id,
      entityType: CRM_ENTITY.TASK,
      entityId: t.task_id,
      eventType: level === 1 ? 'task_escalated_l1' : 'task_escalated_l2',
      message,
    };
    await this.notifications.notify(base, to);
    await this.notifications.notify(
      {
        ...base,
        message: `Your follow-up "${t.title}" is overdue and has been escalated`,
      },
      t.assigned_to,
    );
    await this.audit.log(actor ?? undefined, {
      entityType: CRM_ENTITY.TASK,
      entityId: String(t.task_id),
      action: 'escalate',
      newStatus: `level_${level}`,
      metadata: { to },
    });
  }

  /** Sends due reminders to their assignees (in-app notification) exactly once. */
  async processReminders(
    now = new Date(),
    instituteId?: string,
  ): Promise<{ sent: number }> {
    const due = await this.prisma.crmTask.findMany({
      where: {
        ...(instituteId ? { institute_id: instituteId } : {}),
        status: 'pending',
        remind_at: { lte: now },
        reminder_sent_at: null,
        due_at: { gt: new Date(now.getTime() - 15 * 60000) },
      },
      include: TASK_INCLUDE,
      take: 500,
    });
    let sent = 0;
    for (const t of due) {
      const claimed = await this.prisma.crmTask.updateMany({
        where: {
          task_id: t.task_id,
          reminder_sent_at: null,
          status: 'pending',
        },
        data: { reminder_sent_at: now },
      });
      if (claimed.count === 0) continue;
      await this.notifications.notify(
        {
          instituteId: t.institute_id,
          entityType: CRM_ENTITY.TASK,
          entityId: t.task_id,
          eventType: 'task_reminder',
          message: `Reminder: ${t.title}${t.lead?.name ? ` (${t.lead.name})` : ''} at ${t.due_at.toISOString().slice(11, 16)} UTC`,
        },
        t.assigned_to,
      );
      sent += 1;
    }
    return { sent };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private assertPending(t: { status: string }) {
    if (t.status !== 'pending') {
      throw new BusinessException(
        'TASK_NOT_PENDING',
        `This task is already ${t.status}`,
        { status: t.status },
        409,
      );
    }
  }

  private parseInstant(v: string, field: string): Date {
    const d = new Date(v);
    if (Number.isNaN(d.getTime()))
      throw new BusinessException(
        'INVALID_DATE',
        `${field} is not a valid date-time`,
      );
    return d;
  }

  private defaultTitle(type: string, leadName?: string): string {
    const label: Record<string, string> = {
      follow_up: 'Follow up',
      call: 'Call',
      meeting: 'Meeting',
      reminder: 'Reminder',
      demo: 'Demo',
      other: 'Task',
    };
    return `${label[type] ?? 'Task'}${leadName ? ` with ${leadName}` : ''}`;
  }

  /** Refuses a meeting that overlaps another pending meeting of the same person. */
  private async assertNoClash(
    inst: string,
    userId: string,
    start: Date,
    end: Date | null,
    excludeId: number | null,
  ) {
    const finish =
      end ?? new Date(start.getTime() + DEFAULT_MEETING_MINUTES * 60000);
    const near = await this.prisma.crmTask.findMany({
      where: {
        institute_id: inst,
        assigned_to: userId,
        status: 'pending',
        type: 'meeting',
        ...(excludeId ? { task_id: { not: excludeId } } : {}),
        due_at: { lt: finish, gt: new Date(start.getTime() - 12 * 3600000) },
      },
      select: { task_id: true, title: true, due_at: true, end_at: true },
    });
    const clash = near.find((m) => {
      const mEnd =
        m.end_at ??
        new Date(m.due_at.getTime() + DEFAULT_MEETING_MINUTES * 60000);
      return m.due_at < finish && mEnd > start;
    });
    if (clash) {
      throw new BusinessException(
        'MEETING_CLASH',
        `Another meeting overlaps this time: "${clash.title}" at ${clash.due_at.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
        { task_id: clash.task_id },
        409,
      );
    }
  }
}
