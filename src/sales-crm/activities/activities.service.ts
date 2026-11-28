import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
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
  ValidateNested,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { CrmAccessService } from '../common/crm-access.service';
import {
  PageQueryDto,
  isUniqueViolation,
  toBool,
  trim,
} from '../common/crm-common';
import { CrmCoreService } from '../common/crm-core.service';
import { CALL_OUTCOMES, clean } from '../common/crm-logic';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { dayRange, localYmd, spanRange } from '../common/crm-time.util';
import { CrmLeadsService } from '../leads/leads.service';
import type { CrmActor } from '../common/crm-actor';
import { CrmScopeService } from '../common/crm-scope.service';
import { CrmCustomersService } from '../leads/customers.service';
import { CrmTasksService, CreateTaskDto } from './tasks.service';

export const ACTIVITY_TYPES = [
  'call',
  'meeting',
  'visit',
  'email',
  'whatsapp',
  'sms',
  'demo',
  'note',
  'other',
] as const;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

export class FollowUpInlineDto {
  @Transform(trim) @IsString() @IsNotEmpty() due_at: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(160) title?: string;
  @IsOptional()
  @IsIn(['follow_up', 'call', 'meeting', 'reminder', 'demo', 'other'])
  type?: CreateTaskDto['type'];
}

export class CreateActivityDto {
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() customer_id?: number;
  @IsOptional() @IsInt() task_id?: number;
  @IsIn(ACTIVITY_TYPES as readonly string[])
  type: (typeof ACTIVITY_TYPES)[number];
  @IsOptional() @IsIn(['inbound', 'outbound']) direction?:
    'inbound' | 'outbound';
  @IsOptional() @Transform(trim) @IsString() @MaxLength(200) subject?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(4000) notes?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) outcome?: string;
  @IsOptional() @IsInt() @Min(0) @Max(1440) duration_minutes?: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(200) location?: string;
  /** When it happened (default: now). */
  @IsOptional() @Transform(trim) @IsString() occurred_at?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  client_uuid?: string;
  /** Schedule the next follow-up while logging this one. */
  @IsOptional()
  @ValidateNested()
  @Type(() => FollowUpInlineDto)
  follow_up?: FollowUpInlineDto;
}

export class UpdateActivityDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  subject?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(4000) notes?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) outcome?: string;
  @IsOptional() @IsInt() @Min(0) @Max(1440) duration_minutes?: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(200) location?: string;
}

export class ActivityQueryDto extends PageQueryDto {
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() customer_id?: number;
  /** A user id or `me`. */
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
  @IsOptional() @IsIn(ACTIVITY_TYPES as readonly string[]) type?: string;
  @IsOptional() @Matches(YMD) from?: string;
  @IsOptional() @Matches(YMD) to?: string;
}

export class DailyQueryDto {
  @IsOptional() @Matches(YMD) date?: string;
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() include_items?: boolean;
}

const DEFAULT_SUBJECT: Record<string, string> = {
  call: 'Call',
  meeting: 'Meeting',
  visit: 'Visit',
  email: 'E-mail',
  whatsapp: 'WhatsApp message',
  sms: 'SMS',
  demo: 'Demo',
  note: 'Note',
  other: 'Activity',
};

/** What happened: calls, meetings, visits, e-mails and notes logged by salespeople. */
@Injectable()
export class CrmActivitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly access: CrmAccessService,
    private readonly leads: CrmLeadsService,
    private readonly tasks: CrmTasksService,
    private readonly scope: CrmScopeService,
    private readonly customers: CrmCustomersService,
  ) {}

  async create(actor: CrmPlatformUser, dto: CreateActivityDto) {
    const inst = actor.institute_id;
    if (dto.client_uuid) {
      const existing = await this.prisma.crmActivity.findFirst({
        where: { institute_id: inst, client_uuid: dto.client_uuid },
      });
      if (existing) return { ...existing, replayed: true };
    }
    if (
      !dto.lead_id &&
      !dto.customer_id &&
      dto.type !== 'note' &&
      dto.type !== 'other'
    ) {
      throw new BusinessException(
        'INVALID_ACTIVITY',
        'Choose the lead or customer this activity was with',
      );
    }
    let customerId = dto.customer_id ?? null;
    let leadName: string | null = null;
    let recordBranch: number | null = null;
    if (dto.lead_id) {
      const lead = await this.leads.loadLead(actor, dto.lead_id, undefined, true);
      customerId = customerId ?? lead.customer_id;
      leadName = lead.name;
      recordBranch = lead.branch_id;
    }
    if (dto.customer_id) {
      // the customer must be one the caller may see (and change): another branch's customer is not found
      const c = await this.customers.loadCustomer(actor, dto.customer_id, true);
      recordBranch = recordBranch ?? c.branch_id;
    }
    if (dto.task_id) {
      const t = await this.prisma.crmTask.findFirst({
        where: { task_id: dto.task_id, institute_id: inst },
        select: { task_id: true, assigned_to: true, created_by: true },
      });
      const seen = await this.core.visibility(actor);
      if (!t || !(this.core.canSee(seen, t.assigned_to) || this.core.canSee(seen, t.created_by)))
        throw new NotFoundException(`Task #${dto.task_id} not found`);
    }
    if (
      dto.outcome &&
      dto.type === 'call' &&
      !(CALL_OUTCOMES as readonly string[]).includes(dto.outcome)
    ) {
      throw new BusinessException(
        'INVALID_OUTCOME',
        `A call outcome must be one of: ${CALL_OUTCOMES.join(', ')}`,
      );
    }
    const now = new Date();
    const at = dto.occurred_at ? new Date(dto.occurred_at) : now;
    if (Number.isNaN(at.getTime()))
      throw new BusinessException(
        'INVALID_DATE',
        'occurred_at is not a valid date-time',
      );
    if (at.getTime() > now.getTime() + 5 * 60000) {
      throw new BusinessException(
        'FUTURE_ACTIVITY',
        'An activity cannot be logged in the future — schedule a follow-up instead',
      );
    }
    if (now.getTime() - at.getTime() > 400 * 86400000) {
      throw new BusinessException(
        'INVALID_DATE',
        'occurred_at is more than a year ago',
      );
    }
    const profile = await this.core.profileOf(inst, actor.eddva_user_id);
    // the branch of a record: a module login keeps its old rule (its own salesperson profile); a platform caller's is the record's
    // branch (the lead's or customer's), else the one they work in
    const activityBranch = (actor as CrmActor).platform
      ? await this.core.branchFor(actor as CrmActor, recordBranch)
      : (profile?.branch_id ?? null);
    let created: Prisma.CrmActivityGetPayload<object>;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const a = await tx.crmActivity.create({
          data: {
            institute_id: inst,
            lead_id: dto.lead_id ?? null,
            customer_id: customerId,
            task_id: dto.task_id ?? null,
            type: dto.type,
            direction:
              dto.direction ?? (dto.type === 'call' ? 'outbound' : null),
            subject:
              clean(dto.subject) ??
              `${DEFAULT_SUBJECT[dto.type]}${leadName ? ` with ${leadName}` : ''}`,
            notes: clean(dto.notes),
            outcome: clean(dto.outcome),
            duration_minutes: dto.duration_minutes ?? null,
            location: clean(dto.location),
            occurred_at: at,
            user_id: actor.eddva_user_id,
            user_name: actor.user_name,
            branch_id: activityBranch,
            client_uuid: clean(dto.client_uuid),
          },
        });
        if (dto.lead_id) await this.core.touchLead(tx, dto.lead_id, at);
        return a;
      });
    } catch (err) {
      if (isUniqueViolation(err) && dto.client_uuid) {
        const again = await this.prisma.crmActivity.findFirst({
          where: { institute_id: inst, client_uuid: dto.client_uuid },
        });
        if (again) return { ...again, replayed: true };
      }
      throw err;
    }
    let follow_up: unknown = null;
    if (dto.follow_up) {
      follow_up = await this.tasks.create(actor, {
        lead_id: dto.lead_id,
        customer_id: customerId ?? undefined,
        type: dto.follow_up.type ?? 'follow_up',
        title:
          dto.follow_up.title ??
          `Follow up${leadName ? ` with ${leadName}` : ''}`,
        due_at: dto.follow_up.due_at,
      });
    }
    return { ...created, follow_up };
  }

  async list(actor: CrmPlatformUser, q: ActivityQueryDto) {
    const vis = await this.core.visibility(actor);
    const settings = await this.core.settings(actor.institute_id);
    const { skip, take, page, limit } = parsePagination(q);
    const userId = q.user_id === 'me' ? actor.eddva_user_id : q.user_id;
    const ids = this.core.narrow(vis, userId);
    const where: Prisma.CrmActivityWhereInput = {
      institute_id: actor.institute_id,
      ...(q.lead_id ? { lead_id: q.lead_id } : {}),
      ...(q.customer_id ? { customer_id: q.customer_id } : {}),
      ...(q.type ? { type: q.type as (typeof ACTIVITY_TYPES)[number] } : {}),
      ...(q.q
        ? {
            OR: [
              { subject: { contains: q.q, mode: 'insensitive' } },
              { notes: { contains: q.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    if (q.from || q.to) {
      const r = spanRange(
        q.from ?? '1970-01-01',
        q.to ?? '2999-12-31',
        settings.timezone,
      );
      where.occurred_at = {
        ...(q.from ? { gte: r.start } : {}),
        ...(q.to ? { lt: r.end } : {}),
      };
    }
    if (ids) {
      where.AND = [
        {
          OR: [
            { user_id: { in: ids } },
            { lead: { assigned_to: { in: ids } } },
          ],
        },
      ];
      if (userId) where.user_id = userId; // an explicit filter means "logged by this person"
    }
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.crmActivity.findMany({
        where,
        include: {
          lead: { select: { lead_id: true, lead_no: true, name: true } },
        },
        orderBy: { occurred_at: 'desc' },
        skip,
        take,
      }),
      this.prisma.crmActivity.count({ where }),
    ]);
    return { data: rows, pagination: buildMeta(total, page, limit) };
  }

  async update(actor: CrmPlatformUser, id: number, dto: UpdateActivityDto) {
    await this.find(actor, id, true);
    if (dto.outcome !== undefined) {
      const cur = await this.prisma.crmActivity.findUniqueOrThrow({
        where: { activity_id: id },
        select: { type: true },
      });
      if (
        cur.type === 'call' &&
        dto.outcome &&
        !(CALL_OUTCOMES as readonly string[]).includes(dto.outcome)
      ) {
        throw new BusinessException(
          'INVALID_OUTCOME',
          `A call outcome must be one of: ${CALL_OUTCOMES.join(', ')}`,
        );
      }
    }
    return this.prisma.crmActivity.update({
      where: { activity_id: id },
      data: {
        ...(dto.subject !== undefined ? { subject: dto.subject } : {}),
        ...(dto.notes !== undefined ? { notes: clean(dto.notes) } : {}),
        ...(dto.outcome !== undefined ? { outcome: clean(dto.outcome) } : {}),
        ...(dto.duration_minutes !== undefined
          ? { duration_minutes: dto.duration_minutes }
          : {}),
        ...(dto.location !== undefined
          ? { location: clean(dto.location) }
          : {}),
      },
    });
  }

  async remove(actor: CrmPlatformUser, id: number) {
    await this.find(actor, id, true);
    await this.prisma.crmActivity.delete({ where: { activity_id: id } });
    return { deleted: true };
  }

  /** One salesperson's day (or, for managers, the whole team's): counts by type plus the items. */
  async daily(actor: CrmPlatformUser, q: DailyQueryDto) {
    const vis = await this.core.visibility(actor);
    const settings = await this.core.settings(actor.institute_id);
    const ymd = q.date ?? localYmd(new Date(), settings.timezone);
    const userId = q.user_id === 'me' ? actor.eddva_user_id : q.user_id;
    const ids = this.core.narrow(vis, userId);
    const range = dayRange(ymd, settings.timezone);
    const where: Prisma.CrmActivityWhereInput = {
      institute_id: actor.institute_id,
      occurred_at: { gte: range.start, lt: range.end },
      ...(ids ? { user_id: { in: ids } } : {}),
    };
    const [rows, completedTasks, newLeads] = await Promise.all([
      this.prisma.crmActivity.findMany({
        where,
        include: {
          lead: { select: { lead_id: true, lead_no: true, name: true } },
        },
        orderBy: { occurred_at: 'asc' },
      }),
      this.prisma.crmTask.count({
        where: {
          institute_id: actor.institute_id,
          status: 'completed',
          completed_at: { gte: range.start, lt: range.end },
          ...(ids ? { assigned_to: { in: ids } } : {}),
        },
      }),
      this.prisma.crmLead.count({
        where: {
          institute_id: actor.institute_id,
          created_at: { gte: range.start, lt: range.end },
          ...(ids ? { created_by: { in: ids } } : {}),
        },
      }),
    ]);
    const by: Record<string, number> = {};
    let minutes = 0;
    for (const r of rows) {
      by[r.type] = (by[r.type] ?? 0) + 1;
      minutes += r.duration_minutes ?? 0;
    }
    return {
      date: ymd,
      total: rows.length,
      by_type: by,
      call_minutes: rows
        .filter((r) => r.type === 'call')
        .reduce((n, r) => n + (r.duration_minutes ?? 0), 0),
      total_minutes: minutes,
      leads_touched: new Set(
        rows.filter((r) => r.lead_id).map((r) => r.lead_id),
      ).size,
      follow_ups_completed: completedTasks,
      leads_created: newLeads,
      ...(q.include_items === false ? {} : { items: rows }),
    };
  }

  private async find(actor: CrmPlatformUser, id: number, forWrite = false) {
    const a = await this.prisma.crmActivity.findFirst({
      where: { activity_id: id, institute_id: actor.institute_id },
    });
    const vis = await this.core.visibility(actor);
    if (!a || !this.core.canSee(vis, a.user_id))
      throw new NotFoundException(`Activity #${id} not found`);
    // an activity of a closed branch can be read but not changed
    if (forWrite) await this.scope.assertWritable(actor as CrmActor, a.branch_id);
    return a;
  }
}
