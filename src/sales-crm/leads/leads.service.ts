import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { CrmAccessService } from '../common/crm-access.service';
import { CrmAuditService } from '../common/crm-audit.service';
import {
  CRM_ENTITY,
  Db,
  PageQueryDto,
  emptyToUndefined,
  isUniqueViolation,
  toBool,
  toList,
  trim,
} from '../common/crm-common';
import { CrmCoreService, Visibility } from '../common/crm-core.service';
import type { CrmActor } from '../common/crm-actor';
import { CrmScopeService } from '../common/crm-scope.service';
import { CrmNotificationService } from '../common/crm-notification.service';
import {
  clean,
  isPlausiblePhone,
  normEmail,
  normPhone,
  num,
  remindAtFor,
  omit,
  str,
} from '../common/crm-logic';
import { buildMeta, parsePagination } from '../common/pagination.util';
import {
  dateOnly,
  dayRange,
  isYmd,
  localYmd,
  spanRange,
  ymdOf,
} from '../common/crm-time.util';

export const LEAD_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export const LEAD_STATUSES = ['open', 'on_hold', 'won', 'lost'] as const;
type Priority = (typeof LEAD_PRIORITIES)[number];

const YMD = /^\d{4}-\d{2}-\d{2}$/;

// ── DTOs ────────────────────────────────────────────────────────────────────

export class CreateLeadDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(120) name: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(120) company?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) alt_phone?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsEmail() email?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) address?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) city?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) state?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  postal_code?: string;
  @IsOptional() @IsInt() source_id?: number;
  @IsOptional() @IsInt() category_id?: number;
  @IsOptional() @IsIn(LEAD_PRIORITIES as readonly string[]) priority?: Priority;
  @IsOptional() @IsInt() stage_id?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100000000000) expected_value?: number;
  @IsOptional()
  @Matches(YMD, { message: 'expected_close_on must be YYYY-MM-DD' })
  expected_close_on?: string;
  @IsOptional() @Transform(trim) @IsString() assigned_to?: string;
  @IsOptional() @IsInt() branch_id?: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) notes?: string;
  /** Create the lead even though it matches an existing one (the match is then recorded on it). */
  @IsOptional() @Transform(toBool) @IsBoolean() allow_duplicate?: boolean;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  client_uuid?: string;
  /** Schedule the first follow-up in the same call. */
  @IsOptional() @Transform(trim) @IsString() first_follow_up_at?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(160)
  first_follow_up_title?: string;
}

export class UpdateLeadDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(120) company?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) alt_phone?: string;
  @IsOptional() @Transform(trim) @IsString() email?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) address?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) city?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) state?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  postal_code?: string;
  @IsOptional() source_id?: number | null;
  @IsOptional() category_id?: number | null;
  @IsOptional() @IsIn(LEAD_PRIORITIES as readonly string[]) priority?: Priority;
  @IsOptional() @IsNumber() @Min(0) @Max(100000000000) expected_value?: number;
  @IsOptional() expected_close_on?: string | null;
  @IsOptional() branch_id?: number | null;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) notes?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() allow_duplicate?: boolean;
}

export class AssignLeadDto {
  /** null / omitted = unassign. */
  @IsOptional() @Transform(trim) @IsString() assigned_to?: string | null;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
  /** Move the lead's pending follow-ups to the new owner too (default true). */
  @IsOptional() @Transform(toBool) @IsBoolean() reassign_tasks?: boolean;
}

export class BulkAssignDto extends AssignLeadDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  lead_ids: number[];
}

export class MoveStageDto {
  @IsInt() stage_id: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
  /** Needed when the target stage is a "lost" stage. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  lost_reason?: string;
  /** Needed when the target stage is a "won" stage. */
  @IsOptional() @IsNumber() @Min(0.01) won_value?: number;
}

export class HoldDto {
  @IsIn(['open', 'on_hold']) status: 'open' | 'on_hold';
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) reason?: string;
}

export class ConvertLeadDto {
  /** The deal value that becomes the booked sale. */
  @IsNumber() @Min(0.01) @Max(100000000000) won_value: number;
  @IsOptional()
  @Matches(YMD, { message: 'sale_date must be YYYY-MM-DD' })
  sale_date?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string;
  /** Link to an existing customer instead of creating one from the lead. */
  @IsOptional() @IsInt() customer_id?: number;
  /** Salesperson credited with the sale (default: the lead's owner). */
  @IsOptional() @Transform(trim) @IsString() credited_to?: string;
  @IsOptional() @IsInt() stage_id?: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}

export class LoseLeadDto {
  @Transform(trim)
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  lost_reason: string;
  @IsOptional() @IsInt() stage_id?: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}

export class ReopenLeadDto {
  @IsOptional() @IsInt() stage_id?: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}

export class MergeLeadsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(20)
  @IsInt({ each: true })
  source_ids: number[];
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) note?: string;
}

export class DuplicateCheckQueryDto {
  @IsOptional() @Transform(trim) @IsString() phone?: string;
  @IsOptional() @Transform(trim) @IsString() alt_phone?: string;
  @IsOptional() @Transform(trim) @IsString() email?: string;
  @IsOptional() @IsInt() exclude_id?: number;
}

export class ImportLeadsDto {
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(500) rows: Array<
    Record<string, unknown>
  >;
  /** Create rows that match an existing lead (flagged as duplicates) instead of skipping them. */
  @IsOptional() @Transform(toBool) @IsBoolean() allow_duplicates?: boolean;
  /** Owner of every imported lead (default: the importing user, or unassigned for an admin). */
  @IsOptional() @Transform(trim) @IsString() assigned_to?: string;
  @IsOptional() @IsInt() source_id?: number;
}

export class LeadQueryDto extends PageQueryDto {
  @IsOptional() @IsInt() stage_id?: number;
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @IsIn(LEAD_STATUSES as readonly string[], { each: true })
  status?: string[];
  @IsOptional()
  @Transform(toList)
  @IsArray()
  @IsIn(LEAD_PRIORITIES as readonly string[], { each: true })
  priority?: string[];
  @IsOptional() @IsInt() source_id?: number;
  @IsOptional() @IsInt() category_id?: number;
  @IsOptional() @IsInt() branch_id?: number;
  /** A user id, `me`, or `unassigned`. */
  @IsOptional() @Transform(trim) @IsString() assigned_to?: string;
  @IsOptional() @Matches(YMD) created_from?: string;
  @IsOptional() @Matches(YMD) created_to?: string;
  @IsOptional()
  @IsIn(['overdue', 'today', 'upcoming', 'none'])
  follow_up?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() stale?: boolean;
  @IsOptional() @Transform(toBool) @IsBoolean() archived?: boolean;
  @IsOptional()
  @IsIn(['created_at', 'updated_at', 'priority', 'follow_up', 'value', 'name'])
  sort?: string;
  @IsOptional() @IsIn(['asc', 'desc']) dir?: 'asc' | 'desc';
}

export class BoardQueryDto {
  @IsOptional() @Transform(trim) @IsString() assigned_to?: string;
  @IsOptional() @IsInt() branch_id?: number;
  @IsOptional() @IsInt() source_id?: number;
  @IsOptional() @IsInt() category_id?: number;
  @IsOptional() @Transform(trim) @IsString() q?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) per_stage?: number;
}

export class HistoryQueryDto {
  @IsOptional() @IsInt() @Min(1) @Max(500) limit?: number;
}

// ── Presentation ────────────────────────────────────────────────────────────

const LEAD_INCLUDE = {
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
} satisfies Prisma.CrmLeadInclude;
type LeadWithRefs = Prisma.CrmLeadGetPayload<{ include: typeof LEAD_INCLUDE }>;

export function presentLead(l: LeadWithRefs, names: Map<string, string>) {
  const rest = omit(l, 'phone_norm', 'email_norm', 'client_uuid');
  return {
    ...rest,
    expected_value: num(l.expected_value),
    won_value: l.won_value === null ? null : num(l.won_value),
    expected_close_on: ymdOf(l.expected_close_on),
    assigned_name: l.assigned_to
      ? (names.get(l.assigned_to) ?? l.assigned_to)
      : null,
  };
}

/** Compact line shown in duplicate warnings. */
export interface DuplicateMatch {
  type: 'lead' | 'customer';
  id: number;
  number: string;
  name: string;
  phone: string | null;
  email: string | null;
  status: string;
  stage?: string;
  assigned_name?: string | null;
  matched_on: string[];
}

// ── Service ─────────────────────────────────────────────────────────────────

@Injectable()
export class CrmLeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly access: CrmAccessService,
    private readonly audit: CrmAuditService,
    private readonly notifications: CrmNotificationService,
    private readonly scope: CrmScopeService,
  ) {}

  // ── Reading ───────────────────────────────────────────────────────────────

  /** A lead the actor may see, or 404 (never reveal that someone else's lead exists). */
  async loadLead(actor: CrmPlatformUser, id: number, vis?: Visibility, forWrite = false) {
    const lead = await this.prisma.crmLead.findFirst({
      where: { lead_id: id, institute_id: actor.institute_id },
      include: LEAD_INCLUDE,
    });
    const v = vis ?? (await this.core.visibility(actor));
    if (!lead || !this.leadVisible(v, lead))
      throw new NotFoundException(`Lead #${id} not found`);
    // a lead of a closed branch can be read but not changed (a module login is never refused here)
    if (forWrite) await this.scope.assertWritable(actor as CrmActor, lead.branch_id);
    return lead;
  }

  private leadVisible(
    vis: Visibility,
    lead: { assigned_to: string | null; created_by: string; branch_id?: number | null },
  ): boolean {
    return (
      vis.all ||
      (lead.assigned_to
        ? vis.ids.includes(lead.assigned_to)
        : vis.ids.includes(lead.created_by)) ||
      // a lead of the caller's branch that nobody owns yet
      (!lead.assigned_to && lead.branch_id != null && !!vis.branchIds?.includes(lead.branch_id))
    );
  }

  private scopeWhere(vis: Visibility): Prisma.CrmLeadWhereInput {
    if (vis.all) return {};
    return {
      OR: [
        { assigned_to: { in: vis.ids } },
        { assigned_to: null, created_by: { in: vis.ids } },
        ...(vis.branchIds?.length ? [{ assigned_to: null, branch_id: { in: vis.branchIds } }] : []),
      ],
    };
  }

  /** Customers a caller kept to a branch can see: the same rule as CrmCustomersService.scopeWhere. */
  private customerScope(vis: Visibility): Prisma.CrmCustomerWhereInput {
    if (vis.all) return {};
    return {
      OR: [
        { owner_user_id: { in: vis.ids } },
        { created_by: { in: vis.ids } },
        { leads: { some: { assigned_to: { in: vis.ids } } } },
        { sales: { some: { user_id: { in: vis.ids } } } },
        ...(vis.branchIds?.length ? [{ owner_user_id: null, branch_id: { in: vis.branchIds } }] : []),
      ],
    };
  }

  async list(actor: CrmPlatformUser, q: LeadQueryDto) {
    const vis = await this.core.visibility(actor);
    const settings = await this.core.settings(actor.institute_id);
    const tz = settings.timezone;
    const { skip, take, page, limit } = parsePagination(q);
    const and: Prisma.CrmLeadWhereInput[] = [this.scopeWhere(vis)];
    const where: Prisma.CrmLeadWhereInput = {
      institute_id: actor.institute_id,
      archived_at: q.archived ? { not: null } : null,
      ...(q.stage_id ? { stage_id: q.stage_id } : {}),
      ...(q.status?.length
        ? { status: { in: q.status as Array<(typeof LEAD_STATUSES)[number]> } }
        : {}),
      ...(q.priority?.length
        ? { priority: { in: q.priority as Priority[] } }
        : {}),
      ...(q.source_id ? { source_id: q.source_id } : {}),
      ...(q.category_id ? { category_id: q.category_id } : {}),
      ...(q.branch_id ? { branch_id: q.branch_id } : {}),
      AND: and,
    };
    if (q.assigned_to === 'unassigned') where.assigned_to = null;
    else if (q.assigned_to === 'me') where.assigned_to = actor.eddva_user_id;
    else if (q.assigned_to) {
      this.core.narrow(vis, q.assigned_to);
      where.assigned_to = q.assigned_to;
    }
    if (q.q) {
      const t = q.q.trim();
      const digits = normPhone(t);
      and.push({
        OR: [
          { name: { contains: t, mode: 'insensitive' } },
          { company: { contains: t, mode: 'insensitive' } },
          { lead_no: { contains: t, mode: 'insensitive' } },
          { email: { contains: t, mode: 'insensitive' } },
          { city: { contains: t, mode: 'insensitive' } },
          { phone: { contains: t } },
          ...(digits ? [{ phone_norm: { contains: digits } }] : []),
        ],
      });
    }
    if (q.created_from || q.created_to) {
      const r = spanRange(
        q.created_from ?? '1970-01-01',
        q.created_to ?? '2999-12-31',
        tz,
      );
      where.created_at = {
        ...(q.created_from ? { gte: r.start } : {}),
        ...(q.created_to ? { lt: r.end } : {}),
      };
    }
    const now = new Date();
    if (q.follow_up === 'overdue') {
      and.push({
        status: { in: ['open', 'on_hold'] },
        next_follow_up_at: { lt: now },
      });
    } else if (q.follow_up === 'today') {
      const d = dayRange(localYmd(now, tz), tz);
      and.push({ next_follow_up_at: { gte: d.start, lt: d.end } });
    } else if (q.follow_up === 'upcoming') {
      and.push({ next_follow_up_at: { gte: now } });
    } else if (q.follow_up === 'none') {
      and.push({
        status: { in: ['open', 'on_hold'] },
        next_follow_up_at: null,
      });
    }
    if (q.stale) {
      const cutoff = new Date(
        now.getTime() - settings.stale_lead_days * 86400000,
      );
      and.push({
        status: { in: ['open', 'on_hold'] },
        OR: [
          { last_activity_at: { lt: cutoff } },
          { last_activity_at: null, created_at: { lt: cutoff } },
        ],
      });
    }
    const dir = q.dir ?? 'desc';
    const orderBy: Prisma.CrmLeadOrderByWithRelationInput[] =
      q.sort === 'priority'
        ? [{ priority: dir }, { created_at: 'desc' }]
        : q.sort === 'follow_up'
          ? [
              { next_follow_up_at: { sort: dir, nulls: 'last' } },
              { lead_id: 'desc' },
            ]
          : q.sort === 'value'
            ? [{ expected_value: dir }, { lead_id: 'desc' }]
            : q.sort === 'name'
              ? [{ name: dir }]
              : q.sort === 'updated_at'
                ? [{ updated_at: dir }]
                : [{ created_at: dir }, { lead_id: 'desc' }];
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.crmLead.findMany({
        where,
        include: LEAD_INCLUDE,
        orderBy,
        skip,
        take,
      }),
      this.prisma.crmLead.count({ where }),
    ]);
    const names = await this.core.userNames(
      actor.institute_id,
      rows.map((r) => r.assigned_to),
    );
    return {
      data: rows.map((r) => presentLead(r, names)),
      pagination: buildMeta(total, page, limit),
    };
  }

  /** Kanban view: every active stage with its count, value and the top leads in it. */
  async board(actor: CrmPlatformUser, q: BoardQueryDto) {
    const vis = await this.core.visibility(actor);
    await this.core.settings(actor.institute_id);
    const and: Prisma.CrmLeadWhereInput[] = [this.scopeWhere(vis)];
    const base: Prisma.CrmLeadWhereInput = {
      institute_id: actor.institute_id,
      archived_at: null,
      ...(q.branch_id ? { branch_id: q.branch_id } : {}),
      ...(q.source_id ? { source_id: q.source_id } : {}),
      ...(q.category_id ? { category_id: q.category_id } : {}),
      AND: and,
    };
    if (q.assigned_to === 'unassigned') base.assigned_to = null;
    else if (q.assigned_to === 'me') base.assigned_to = actor.eddva_user_id;
    else if (q.assigned_to) {
      this.core.narrow(vis, q.assigned_to);
      base.assigned_to = q.assigned_to;
    }
    if (q.q) {
      and.push({
        OR: [
          { name: { contains: q.q, mode: 'insensitive' } },
          { company: { contains: q.q, mode: 'insensitive' } },
          { lead_no: { contains: q.q, mode: 'insensitive' } },
        ],
      });
    }
    const stages = await this.prisma.crmStage.findMany({
      where: { institute_id: actor.institute_id, is_active: true },
      orderBy: [{ position: 'asc' }, { stage_id: 'asc' }],
    });
    const sums = await this.prisma.crmLead.groupBy({
      by: ['stage_id'],
      where: base,
      _count: { _all: true },
      _sum: { expected_value: true },
    });
    const sumBy = new Map(sums.map((s) => [s.stage_id, s]));
    const perStage = q.per_stage ?? 25;
    const columns = await Promise.all(
      stages.map(async (s) => {
        const rows = await this.prisma.crmLead.findMany({
          where: { ...base, stage_id: s.stage_id },
          include: LEAD_INCLUDE,
          orderBy:
            s.kind === 'open'
              ? [{ priority: 'desc' }, { updated_at: 'desc' }]
              : [{ updated_at: 'desc' }],
          take: perStage,
        });
        return { stage: s, rows };
      }),
    );
    const names = await this.core.userNames(
      actor.institute_id,
      columns.flatMap((c) => c.rows.map((r) => r.assigned_to)),
    );
    return {
      stages: columns.map(({ stage, rows }) => {
        const agg = sumBy.get(stage.stage_id);
        return {
          stage_id: stage.stage_id,
          name: stage.name,
          kind: stage.kind,
          color: stage.color,
          probability: stage.probability,
          count: agg?._count._all ?? 0,
          value: num(agg?._sum.expected_value),
          leads: rows.map((r) => presentLead(r, names)),
        };
      }),
    };
  }

  async get(actor: CrmPlatformUser, id: number) {
    const lead = await this.loadLead(actor, id);
    const [contacts, tasks, sales, counts, customer, dupOf] = await Promise.all(
      [
        this.prisma.crmContact.findMany({
          where: { lead_id: id },
          orderBy: [{ is_primary: 'desc' }, { contact_id: 'asc' }],
        }),
        this.prisma.crmTask.findMany({
          where: { lead_id: id, status: 'pending' },
          orderBy: { due_at: 'asc' },
          take: 20,
        }),
        this.prisma.crmSale.findMany({
          where: { lead_id: id },
          include: { payments: { select: { amount: true } } },
          orderBy: { sale_date: 'desc' },
        }),
        this.prisma.crmActivity.groupBy({
          by: ['type'],
          where: { lead_id: id },
          _count: { _all: true },
        }),
        lead.customer_id
          ? this.prisma.crmCustomer.findUnique({
              where: { customer_id: lead.customer_id },
              select: { customer_id: true, customer_no: true, name: true },
            })
          : null,
        lead.duplicate_of_id
          ? this.prisma.crmLead.findUnique({
              where: { lead_id: lead.duplicate_of_id },
              select: { lead_id: true, lead_no: true, name: true },
            })
          : null,
      ],
    );
    const names = await this.core.userNames(actor.institute_id, [
      lead.assigned_to,
      lead.created_by,
      ...tasks.map((t) => t.assigned_to),
      ...sales.map((s) => s.user_id),
    ]);
    return {
      ...presentLead(lead, names),
      created_by_name: lead.created_by_name,
      customer,
      duplicate_of: dupOf,
      contacts,
      open_tasks: tasks.map((t) => ({
        ...t,
        assigned_to_name: t.assigned_to_name,
      })),
      sales: sales.map(({ payments, ...s }) => {
        const paid = payments.reduce((n, p) => n + num(p.amount), 0);
        return {
          ...s,
          amount: num(s.amount),
          paid,
          outstanding: Math.max(0, num(s.amount) - paid),
        };
      }),
      activity_counts: Object.fromEntries(
        counts.map((c) => [c.type, c._count._all]),
      ),
    };
  }

  async history(actor: CrmPlatformUser, id: number, q: HistoryQueryDto) {
    await this.loadLead(actor, id);
    return this.prisma.crmLeadHistory.findMany({
      where: { lead_id: id },
      orderBy: [{ created_at: 'desc' }, { history_id: 'desc' }],
      take: q.limit ?? 200,
    });
  }

  /** Everything that happened around the lead — history, activities and tasks — newest first. */
  async timeline(actor: CrmPlatformUser, id: number, q: HistoryQueryDto) {
    await this.loadLead(actor, id);
    const take = q.limit ?? 200;
    const [history, activities, tasks] = await Promise.all([
      this.prisma.crmLeadHistory.findMany({
        where: { lead_id: id },
        orderBy: { created_at: 'desc' },
        take,
      }),
      this.prisma.crmActivity.findMany({
        where: { lead_id: id },
        orderBy: { occurred_at: 'desc' },
        take,
      }),
      this.prisma.crmTask.findMany({
        where: { lead_id: id },
        orderBy: { due_at: 'desc' },
        take,
      }),
    ]);
    const events = [
      ...history.map((h) => ({
        kind: 'history' as const,
        at: h.created_at,
        type: h.event_type,
        title: h.event_type.replace(/_/g, ' '),
        detail: [
          h.from_value && h.to_value
            ? `${h.from_value} → ${h.to_value}`
            : (h.to_value ?? h.from_value),
          h.note,
        ]
          .filter(Boolean)
          .join(' · '),
        by: h.actor_name,
        ref_id: h.history_id,
      })),
      ...activities.map((a) => ({
        kind: 'activity' as const,
        at: a.occurred_at,
        type: a.type,
        title: a.subject,
        detail: [
          a.direction,
          a.outcome,
          a.duration_minutes ? `${a.duration_minutes} min` : null,
          a.notes,
        ]
          .filter(Boolean)
          .join(' · '),
        by: a.user_name,
        ref_id: a.activity_id,
      })),
      ...tasks.map((t) => ({
        kind: 'task' as const,
        at: t.due_at,
        type: t.type,
        title: t.title,
        detail: [t.status, t.outcome, t.completion_note]
          .filter(Boolean)
          .join(' · '),
        by: t.assigned_to_name,
        ref_id: t.task_id,
      })),
    ];
    return events
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, take);
  }

  // ── Duplicate detection ───────────────────────────────────────────────────

  async findDuplicates(
    instituteId: string,
    keys: {
      phone?: string | null;
      alt_phone?: string | null;
      email?: string | null;
    },
    excludeLeadId?: number,
    kept?: Visibility,
  ): Promise<DuplicateMatch[]> {
    const phones = [normPhone(keys.phone), normPhone(keys.alt_phone)].filter(
      (p): p is string => !!p,
    );
    const email = normEmail(keys.email);
    if (phones.length === 0 && !email) return [];
    const or: Array<Record<string, unknown>> = [];
    if (phones.length) or.push({ phone_norm: { in: phones } });
    if (email) or.push({ email_norm: email });
    const [leads, customers] = await Promise.all([
      this.prisma.crmLead.findMany({
        where: {
          institute_id: instituteId,
          archived_at: null,
          ...(excludeLeadId ? { lead_id: { not: excludeLeadId } } : {}),
          ...(kept ? { AND: [this.scopeWhere(kept)] } : {}),
          OR: or,
        },
        include: { stage: { select: { name: true } } },
        orderBy: { created_at: 'desc' },
        take: 10,
      }),
      this.prisma.crmCustomer.findMany({
        where: {
          institute_id: instituteId,
          archived_at: null,
          ...(kept ? { AND: [this.customerScope(kept)] } : {}),
          OR: or,
        },
        orderBy: { created_at: 'desc' },
        take: 5,
      }),
    ]);
    const names = await this.core.userNames(
      instituteId,
      leads.map((l) => l.assigned_to),
    );
    const matchedOn = (p: string | null, e: string | null) => [
      ...(p && phones.includes(p) ? ['phone'] : []),
      ...(e && email && e === email ? ['email'] : []),
    ];
    return [
      ...leads.map((l): DuplicateMatch => ({
        type: 'lead',
        id: l.lead_id,
        number: l.lead_no,
        name: l.name,
        phone: l.phone,
        email: l.email,
        status: l.status,
        stage: l.stage.name,
        assigned_name: l.assigned_to
          ? (names.get(l.assigned_to) ?? null)
          : null,
        matched_on: matchedOn(l.phone_norm, l.email_norm),
      })),
      ...customers.map((c): DuplicateMatch => ({
        type: 'customer',
        id: c.customer_id,
        number: c.customer_no,
        name: c.name,
        phone: c.phone,
        email: c.email,
        status: 'customer',
        matched_on: matchedOn(c.phone_norm, c.email_norm),
      })),
    ];
  }

  async checkDuplicates(actor: CrmPlatformUser, q: DuplicateCheckQueryDto) {
    const matches = await this.findDuplicates(
      actor.institute_id,
      q,
      q.exclude_id,
      await this.core.branchKept(actor as CrmActor),
    );
    return { has_duplicates: matches.length > 0, matches };
  }

  /** Existing groups of leads that share a phone number or e-mail — the clean-up worklist. */
  async duplicateGroups(actor: CrmPlatformUser) {
    const vis = await this.core.visibility(actor);
    const base: Prisma.CrmLeadWhereInput = {
      institute_id: actor.institute_id,
      archived_at: null,
      status: { in: ['open', 'on_hold'] },
      ...this.scopeWhere(vis),
    };
    const [byPhone, byEmail] = await Promise.all([
      this.prisma.crmLead.groupBy({
        by: ['phone_norm'],
        where: { ...base, phone_norm: { not: null } },
        having: { lead_id: { _count: { gt: 1 } } },
        _count: { lead_id: true },
        orderBy: { _count: { lead_id: 'desc' } },
        take: 50,
      }),
      this.prisma.crmLead.groupBy({
        by: ['email_norm'],
        where: { ...base, email_norm: { not: null } },
        having: { lead_id: { _count: { gt: 1 } } },
        _count: { lead_id: true },
        orderBy: { _count: { lead_id: 'desc' } },
        take: 50,
      }),
    ]);
    const groups: Array<{ matched_on: string; key: string; leads: unknown[] }> =
      [];
    const names = new Map<string, string>();
    const fetch = async (
      field: 'phone_norm' | 'email_norm',
      key: string,
      label: string,
    ) => {
      const leads = await this.prisma.crmLead.findMany({
        where: { ...base, [field]: key },
        include: { stage: { select: { name: true } } },
        orderBy: { created_at: 'asc' },
      });
      for (const [id, n] of await this.core.userNames(
        actor.institute_id,
        leads.map((l) => l.assigned_to),
      )) {
        names.set(id, n);
      }
      groups.push({
        matched_on: label,
        key,
        leads: leads.map((l) => ({
          lead_id: l.lead_id,
          lead_no: l.lead_no,
          name: l.name,
          phone: l.phone,
          email: l.email,
          stage: l.stage.name,
          status: l.status,
          assigned_name: l.assigned_to
            ? (names.get(l.assigned_to) ?? null)
            : null,
          created_at: l.created_at,
        })),
      });
    };
    for (const g of byPhone)
      await fetch('phone_norm', g.phone_norm as string, 'phone');
    for (const g of byEmail)
      await fetch('email_norm', g.email_norm as string, 'email');
    return { groups };
  }

  // ── Creating ──────────────────────────────────────────────────────────────

  async create(actor: CrmPlatformUser, dto: CreateLeadDto) {
    const settings = await this.core.settings(actor.institute_id);
    if (dto.client_uuid) {
      const existing = await this.prisma.crmLead.findFirst({
        where: {
          institute_id: actor.institute_id,
          client_uuid: dto.client_uuid,
        },
        include: LEAD_INCLUDE,
      });
      if (existing) {
        const names = await this.core.userNames(actor.institute_id, [
          existing.assigned_to,
        ]);
        return { ...presentLead(existing, names), replayed: true };
      }
    }
    this.validateContact(dto);
    const inst = actor.institute_id;

    const stage = dto.stage_id
      ? await this.requireStage(inst, dto.stage_id)
      : await this.entryStage(inst);
    if (stage.kind !== 'open') {
      throw new BusinessException(
        'INVALID_STAGE',
        'New leads start in an open stage. Use convert / lose to close a lead.',
        { stage_id: stage.stage_id },
      );
    }
    await this.assertLookups(inst, dto);

    let assignee: string | null = null;
    if (dto.assigned_to) {
      if (dto.assigned_to !== actor.eddva_user_id) {
        await this.access.assertPermission(actor, 'leads', 'assign');
      }
      await this.core.requireSalesperson(inst, dto.assigned_to, actor as CrmActor);
      assignee = dto.assigned_to;
    } else if (!this.core.isAdmin(actor)) {
      assignee = actor.eddva_user_id;
    }
    const assigneeProfile = assignee
      ? await this.core.profileOf(inst, assignee)
      : null;
    const branchId = await this.core.branchFor(actor as CrmActor, dto.branch_id, assigneeProfile?.branch_id);

    let duplicateOfId: number | null = null;
    if (settings.duplicate_check) {
      const matches = await this.findDuplicates(inst, dto, undefined, await this.core.branchKept(actor as CrmActor));
      if (matches.length > 0) {
        if (!dto.allow_duplicate) {
          throw new BusinessException(
            'DUPLICATE_LEAD',
            `This looks like an existing ${matches[0].type}: ${matches[0].name} (${matches[0].number}). Open that record, or confirm to create it anyway.`,
            { matches },
            409,
          );
        }
        duplicateOfId = matches.find((m) => m.type === 'lead')?.id ?? null;
      }
    }

    const followUpAt = dto.first_follow_up_at
      ? this.parseInstant(dto.first_follow_up_at, 'first_follow_up_at')
      : null;
    const names = await this.core.userNames(inst, [assignee]);
    let created: { lead_id: number };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const lead_no = await this.core.nextLeadNo(tx, inst);
        const lead = await tx.crmLead.create({
          data: {
            institute_id: inst,
            lead_no,
            name: dto.name,
            company: clean(dto.company),
            phone: clean(dto.phone),
            phone_norm: normPhone(dto.phone),
            alt_phone: clean(dto.alt_phone),
            email: clean(dto.email),
            email_norm: normEmail(dto.email),
            address: clean(dto.address),
            city: clean(dto.city),
            state: clean(dto.state),
            postal_code: clean(dto.postal_code),
            source_id: dto.source_id ?? null,
            category_id: dto.category_id ?? null,
            priority: dto.priority ?? 'medium',
            stage_id: stage.stage_id,
            expected_value: dto.expected_value ?? 0,
            expected_close_on: dto.expected_close_on
              ? dateOnly(dto.expected_close_on)
              : null,
            assigned_to: assignee,
            branch_id: branchId,
            duplicate_of_id: duplicateOfId,
            notes: clean(dto.notes),
            client_uuid: clean(dto.client_uuid),
            created_by: actor.eddva_user_id,
            created_by_name: actor.user_name,
          },
        });
        await this.hist(
          tx,
          actor,
          lead.lead_id,
          'created',
          null,
          stage.name,
          `Lead ${lead_no} created`,
        );
        if (assignee) {
          await this.hist(
            tx,
            actor,
            lead.lead_id,
            'assigned',
            null,
            names.get(assignee) ?? assignee,
          );
        }
        if (duplicateOfId) {
          await this.hist(
            tx,
            actor,
            lead.lead_id,
            'duplicate_flagged',
            null,
            String(duplicateOfId),
            'Created despite a duplicate warning',
          );
        }
        if (followUpAt) {
          await tx.crmTask.create({
            data: {
              institute_id: inst,
              lead_id: lead.lead_id,
              type: 'follow_up',
              title:
                clean(dto.first_follow_up_title) ??
                `Follow up with ${dto.name}`,
              due_at: followUpAt,
              assigned_to: assignee ?? actor.eddva_user_id,
              assigned_to_name: assignee
                ? (names.get(assignee) ?? assignee)
                : actor.user_name,
              reminder_minutes: settings.default_reminder_minutes,
              remind_at: remindAtFor(
                followUpAt,
                settings.default_reminder_minutes,
              ),
              created_by: actor.eddva_user_id,
              created_by_name: actor.user_name,
            },
          });
          await this.core.refreshLeadFollowUp(tx, lead.lead_id);
        }
        return lead;
      });
    } catch (err) {
      if (isUniqueViolation(err) && dto.client_uuid) {
        // Lost a race with a retry of the same request: hand back what the winner created.
        const again = await this.prisma.crmLead.findFirst({
          where: { institute_id: inst, client_uuid: dto.client_uuid },
          include: LEAD_INCLUDE,
        });
        if (again) {
          const nm = await this.core.userNames(inst, [again.assigned_to]);
          return { ...presentLead(again, nm), replayed: true };
        }
      }
      throw err;
    }
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.LEAD,
      entityId: String(created.lead_id),
      action: 'create',
    });
    if (assignee && assignee !== actor.eddva_user_id) {
      await this.notifications.notify(
        {
          instituteId: inst,
          entityType: CRM_ENTITY.LEAD,
          entityId: created.lead_id,
          eventType: 'lead_assigned',
          message: `New lead assigned to you: ${dto.name}`,
        },
        assignee,
      );
    }
    return this.get(actor, created.lead_id);
  }

  async importRows(actor: CrmPlatformUser, dto: ImportLeadsDto) {
    const inst = actor.institute_id;
    const [sources, categories] = await Promise.all([
      this.prisma.crmLeadSource.findMany({ where: { institute_id: inst } }),
      this.prisma.crmLeadCategory.findMany({ where: { institute_id: inst } }),
    ]);
    const sBy = new Map(
      sources.map((s) => [s.name.toLowerCase(), s.source_id]),
    );
    const cBy = new Map(
      categories.map((c) => [c.name.toLowerCase(), c.category_id]),
    );
    const str = (v: unknown) =>
      typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
    const results: Array<{
      row: number;
      status: 'created' | 'duplicate' | 'failed';
      lead_no?: string;
      message?: string;
    }> = [];
    let rowNo = 0;
    for (const raw of dto.rows) {
      rowNo += 1;
      try {
        const lead: CreateLeadDto = {
          name: str(raw.name),
          company: str(raw.company) || undefined,
          phone: str(raw.phone) || undefined,
          alt_phone: str(raw.alt_phone) || undefined,
          email: str(raw.email) || undefined,
          address: str(raw.address) || undefined,
          city: str(raw.city) || undefined,
          state: str(raw.state) || undefined,
          notes: str(raw.notes) || undefined,
          source_id: dto.source_id ?? sBy.get(str(raw.source).toLowerCase()),
          category_id: cBy.get(str(raw.category).toLowerCase()),
          priority: (LEAD_PRIORITIES as readonly string[]).includes(
            str(raw.priority).toLowerCase(),
          )
            ? (str(raw.priority).toLowerCase() as Priority)
            : undefined,
          expected_value:
            str(raw.expected_value) &&
            Number.isFinite(Number(raw.expected_value)) &&
            Number(raw.expected_value) >= 0
              ? Number(raw.expected_value)
              : undefined,
          assigned_to: dto.assigned_to,
          allow_duplicate: dto.allow_duplicates === true,
        };
        if (!lead.name)
          throw new BusinessException('INVALID_LEAD', 'name is required');
        if (lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) {
          throw new BusinessException('INVALID_LEAD', 'email is not valid');
        }
        const created = await this.create(actor, lead);
        results.push({
          row: rowNo,
          status: 'created',
          lead_no: (created as { lead_no: string }).lead_no,
        });
      } catch (err) {
        const e = err as { getResponse?: () => unknown; message?: string };
        const body =
          typeof e.getResponse === 'function'
            ? (e.getResponse() as { error?: string; message?: string })
            : {};
        if (body.error === 'DUPLICATE_LEAD')
          results.push({
            row: rowNo,
            status: 'duplicate',
            message: body.message,
          });
        else
          results.push({
            row: rowNo,
            status: 'failed',
            message: body.message ?? e.message ?? 'Failed',
          });
      }
    }
    const count = (s: string) => results.filter((r) => r.status === s).length;
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.LEAD,
      entityId: 'import',
      action: 'import',
      metadata: {
        rows: dto.rows.length,
        created: count('created'),
        duplicates: count('duplicate'),
        failed: count('failed'),
      },
    });
    return {
      total: results.length,
      created: count('created'),
      duplicates: count('duplicate'),
      failed: count('failed'),
      results,
    };
  }

  // ── Updating ──────────────────────────────────────────────────────────────

  async update(actor: CrmPlatformUser, id: number, dto: UpdateLeadDto) {
    const lead = await this.loadLead(actor, id, undefined, true);
    this.assertEditable(lead);
    const inst = actor.institute_id;
    if (
      dto.email !== undefined &&
      dto.email !== '' &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dto.email)
    ) {
      throw new BusinessException('INVALID_EMAIL', 'email is not valid');
    }
    for (const k of ['phone', 'alt_phone'] as const) {
      if (dto[k] && !isPlausiblePhone(dto[k])) {
        throw new BusinessException(
          'INVALID_PHONE',
          `${k} must contain 7–15 digits`,
        );
      }
    }
    await this.assertLookups(inst, dto);
    const next = {
      phone: dto.phone !== undefined ? clean(dto.phone) : lead.phone,
      alt_phone:
        dto.alt_phone !== undefined ? clean(dto.alt_phone) : lead.alt_phone,
      email: dto.email !== undefined ? clean(dto.email) : lead.email,
    };
    if (!next.phone && !next.alt_phone && !next.email) {
      throw new BusinessException(
        'INVALID_LEAD',
        'A lead needs a phone number or an e-mail address',
      );
    }
    const keysChanged =
      next.phone !== lead.phone ||
      next.alt_phone !== lead.alt_phone ||
      next.email !== lead.email;
    if (
      keysChanged &&
      (await this.core.settings(inst)).duplicate_check &&
      !dto.allow_duplicate
    ) {
      const matches = await this.findDuplicates(inst, next, id, await this.core.branchKept(actor as CrmActor));
      if (matches.length > 0) {
        throw new BusinessException(
          'DUPLICATE_LEAD',
          `These contact details match ${matches[0].name} (${matches[0].number})`,
          { matches },
          409,
        );
      }
    }
    const data: Prisma.CrmLeadUncheckedUpdateInput = {
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      ...(dto.company !== undefined ? { company: clean(dto.company) } : {}),
      ...(dto.phone !== undefined
        ? { phone: next.phone, phone_norm: normPhone(next.phone) }
        : {}),
      ...(dto.alt_phone !== undefined ? { alt_phone: next.alt_phone } : {}),
      ...(dto.email !== undefined
        ? { email: next.email, email_norm: normEmail(next.email) }
        : {}),
      ...(dto.address !== undefined ? { address: clean(dto.address) } : {}),
      ...(dto.city !== undefined ? { city: clean(dto.city) } : {}),
      ...(dto.state !== undefined ? { state: clean(dto.state) } : {}),
      ...(dto.postal_code !== undefined
        ? { postal_code: clean(dto.postal_code) }
        : {}),
      ...(dto.source_id !== undefined ? { source_id: dto.source_id } : {}),
      ...(dto.category_id !== undefined
        ? { category_id: dto.category_id }
        : {}),
      ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
      ...(dto.expected_value !== undefined
        ? { expected_value: dto.expected_value }
        : {}),
      ...(dto.expected_close_on !== undefined
        ? {
            expected_close_on: dto.expected_close_on
              ? this.parseYmd(dto.expected_close_on, 'expected_close_on')
              : null,
          }
        : {}),
      ...(dto.branch_id !== undefined ? { branch_id: dto.branch_id } : {}),
      ...(dto.notes !== undefined ? { notes: clean(dto.notes) } : {}),
    };
    const changed: string[] = [];
    const cmp = (k: keyof typeof lead, label: string, newVal: unknown) => {
      const oldVal =
        lead[k] instanceof Date ? ymdOf(lead[k]) : (lead[k] as unknown);
      if (newVal !== undefined && str(oldVal) !== str(newVal))
        changed.push(label);
    };
    cmp('name', 'name', dto.name);
    cmp(
      'company',
      'company',
      dto.company !== undefined ? clean(dto.company) : undefined,
    );
    cmp('phone', 'phone', dto.phone !== undefined ? next.phone : undefined);
    cmp('email', 'email', dto.email !== undefined ? next.email : undefined);
    cmp('city', 'city', dto.city !== undefined ? clean(dto.city) : undefined);
    cmp('source_id', 'source', dto.source_id);
    cmp('category_id', 'category', dto.category_id);
    cmp(
      'expected_value',
      'expected value',
      dto.expected_value !== undefined ? dto.expected_value : undefined,
    );
    cmp('expected_close_on', 'expected close date', dto.expected_close_on);
    cmp('branch_id', 'branch', dto.branch_id);
    cmp(
      'notes',
      'notes',
      dto.notes !== undefined ? clean(dto.notes) : undefined,
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.crmLead.update({ where: { lead_id: id }, data });
      if (dto.priority !== undefined && dto.priority !== lead.priority) {
        await this.hist(
          tx,
          actor,
          id,
          'priority_changed',
          lead.priority,
          dto.priority,
        );
      }
      if (changed.length > 0)
        await this.hist(tx, actor, id, 'updated', null, changed.join(', '));
    });
    return this.get(actor, id);
  }

  async assign(actor: CrmPlatformUser, id: number, dto: AssignLeadDto) {
    const lead = await this.loadLead(actor, id, undefined, true);
    this.assertEditable(lead);
    const to = dto.assigned_to
      ? await this.core.requireSalesperson(actor.institute_id, dto.assigned_to, actor as CrmActor)
      : null;
    if ((to?.eddva_user_id ?? null) === lead.assigned_to) {
      throw new BusinessException(
        'ALREADY_ASSIGNED',
        'The lead is already with that salesperson',
      );
    }
    const profile = to
      ? await this.core.profileOf(actor.institute_id, to.eddva_user_id)
      : null;
    const names = await this.core.userNames(actor.institute_id, [
      lead.assigned_to,
    ]);
    await this.prisma.$transaction(async (tx) => {
      await tx.crmLead.update({
        where: { lead_id: id },
        data: {
          assigned_to: to?.eddva_user_id ?? null,
          ...(profile?.branch_id ? { branch_id: profile.branch_id } : {}),
        },
      });
      await this.hist(
        tx,
        actor,
        id,
        'assigned',
        lead.assigned_to
          ? (names.get(lead.assigned_to) ?? lead.assigned_to)
          : 'Unassigned',
        to?.user_name ?? 'Unassigned',
        dto.note,
      );
      if (to && dto.reassign_tasks !== false) {
        await tx.crmTask.updateMany({
          where: {
            institute_id: actor.institute_id,
            lead_id: id,
            status: 'pending',
            assigned_to: lead.assigned_to ?? undefined,
          },
          data: {
            assigned_to: to.eddva_user_id,
            assigned_to_name: to.user_name,
          },
        });
      }
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.LEAD,
      entityId: String(id),
      action: 'assign',
      oldStatus: lead.assigned_to ?? undefined,
      newStatus: to?.eddva_user_id,
    });
    if (to && to.eddva_user_id !== actor.eddva_user_id) {
      await this.notifications.notify(
        {
          instituteId: actor.institute_id,
          entityType: CRM_ENTITY.LEAD,
          entityId: id,
          eventType: 'lead_assigned',
          message: `Lead assigned to you: ${lead.name} (${lead.lead_no})`,
        },
        to.eddva_user_id,
      );
    }
    return this.get(actor, id);
  }

  async bulkAssign(actor: CrmPlatformUser, dto: BulkAssignDto) {
    const done: number[] = [];
    const skipped: Array<{ lead_id: number; reason: string }> = [];
    for (const leadId of dto.lead_ids) {
      try {
        await this.assign(actor, leadId, dto);
        done.push(leadId);
      } catch (err) {
        const e = err as { getResponse?: () => unknown; message?: string };
        const body =
          typeof e.getResponse === 'function'
            ? (e.getResponse() as { message?: string })
            : {};
        skipped.push({
          lead_id: leadId,
          reason: body.message ?? e.message ?? 'Failed',
        });
      }
    }
    return { assigned: done.length, skipped };
  }

  // ── Pipeline ──────────────────────────────────────────────────────────────

  async moveStage(actor: CrmPlatformUser, id: number, dto: MoveStageDto) {
    const lead = await this.loadLead(actor, id, undefined, true);
    const target = await this.requireStage(actor.institute_id, dto.stage_id);
    if (target.kind === 'won') {
      await this.access.assertPermission(actor, 'leads', 'convert');
      if (!dto.won_value) {
        throw new BusinessException(
          'WON_VALUE_REQUIRED',
          'Enter the deal value (won_value) to close this lead as won',
        );
      }
      return this.convert(actor, id, {
        won_value: dto.won_value,
        stage_id: target.stage_id,
        note: dto.note,
      });
    }
    if (target.kind === 'lost') {
      return this.lose(actor, id, {
        lost_reason: dto.lost_reason ?? '',
        stage_id: target.stage_id,
        note: dto.note,
      });
    }
    if (lead.status === 'won' || lead.status === 'lost') {
      throw new BusinessException(
        'LEAD_CLOSED',
        `This lead is ${lead.status}. Reopen it before moving it through the pipeline.`,
        { status: lead.status },
        409,
      );
    }
    if (lead.stage_id === target.stage_id) {
      throw new BusinessException(
        'SAME_STAGE',
        'The lead is already in that stage',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.crmLead.update({
        where: { lead_id: id },
        data: { stage_id: target.stage_id, status: 'open' },
      });
      await this.hist(
        tx,
        actor,
        id,
        'stage_changed',
        lead.stage.name,
        target.name,
        dto.note,
      );
      if (lead.status === 'on_hold')
        await this.hist(
          tx,
          actor,
          id,
          'status_changed',
          'on_hold',
          'open',
          'Resumed by stage change',
        );
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.LEAD,
      entityId: String(id),
      action: 'stage',
      oldStatus: lead.stage.name,
      newStatus: target.name,
    });
    return this.get(actor, id);
  }

  async setHold(actor: CrmPlatformUser, id: number, dto: HoldDto) {
    const lead = await this.loadLead(actor, id, undefined, true);
    if (lead.status !== 'open' && lead.status !== 'on_hold') {
      throw new BusinessException(
        'LEAD_CLOSED',
        `This lead is ${lead.status}`,
        { status: lead.status },
        409,
      );
    }
    if (lead.status === dto.status) {
      throw new BusinessException(
        'NO_CHANGE',
        `The lead is already ${dto.status === 'open' ? 'open' : 'on hold'}`,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.crmLead.update({
        where: { lead_id: id },
        data: { status: dto.status },
      });
      await this.hist(
        tx,
        actor,
        id,
        'status_changed',
        lead.status,
        dto.status,
        dto.reason,
      );
    });
    return this.get(actor, id);
  }

  async convert(actor: CrmPlatformUser, id: number, dto: ConvertLeadDto) {
    const lead = await this.loadLead(actor, id, undefined, true);
    const inst = actor.institute_id;
    if (lead.status !== 'open' && lead.status !== 'on_hold') {
      throw new BusinessException(
        'LEAD_CLOSED',
        `This lead is already ${lead.status}`,
        { status: lead.status },
        409,
      );
    }
    const stage = dto.stage_id
      ? await this.requireStage(inst, dto.stage_id)
      : await this.prisma.crmStage.findFirst({
          where: { institute_id: inst, kind: 'won', is_active: true },
          orderBy: [{ position: 'asc' }, { stage_id: 'asc' }],
        });
    if (!stage || stage.kind !== 'won') {
      throw new BusinessException(
        'NO_WON_STAGE',
        'The pipeline has no active "won" stage to convert into',
      );
    }
    const creditedId =
      dto.credited_to ??
      lead.assigned_to ??
      (this.core.isAdmin(actor) ? null : actor.eddva_user_id);
    if (!creditedId) {
      throw new BusinessException(
        'ASSIGN_FIRST',
        'Assign the lead to a salesperson (or choose who is credited with the sale) before converting it',
      );
    }
    const credited = await this.core.requireSalesperson(inst, creditedId, actor as CrmActor);
    const settings = await this.core.settings(inst);
    const saleYmd = dto.sale_date ?? localYmd(new Date(), settings.timezone);
    if (!isYmd(saleYmd))
      throw new BusinessException(
        'INVALID_DATE',
        'sale_date is not a valid date',
      );
    await this.core.assertCommissionOpen(
      this.prisma,
      inst,
      credited.eddva_user_id,
      saleYmd,
    );
    if (dto.customer_id) {
      const c = await this.prisma.crmCustomer.findFirst({
        where: {
          customer_id: dto.customer_id,
          institute_id: inst,
          archived_at: null,
        },
      });
      if (!c)
        throw new BusinessException('INVALID_CUSTOMER', 'Unknown customer');
    }
    const profile = await this.core.profileOf(inst, credited.eddva_user_id);
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      let customerId = dto.customer_id ?? lead.customer_id ?? null;
      let linkedExisting = !!customerId;
      if (!customerId) {
        const existing =
          lead.phone_norm || lead.email_norm
            ? await tx.crmCustomer.findFirst({
                where: {
                  institute_id: inst,
                  archived_at: null,
                  OR: [
                    ...(lead.phone_norm
                      ? [{ phone_norm: lead.phone_norm }]
                      : []),
                    ...(lead.email_norm
                      ? [{ email_norm: lead.email_norm }]
                      : []),
                  ],
                },
              })
            : null;
        if (existing) {
          customerId = existing.customer_id;
          linkedExisting = true;
        } else {
          const c = await tx.crmCustomer.create({
            data: {
              institute_id: inst,
              customer_no: `tmp-${lead.lead_id}-${now.getTime()}`,
              type: lead.company ? 'organization' : 'individual',
              name: lead.company ?? lead.name,
              email: lead.email,
              email_norm: lead.email_norm,
              phone: lead.phone,
              phone_norm: lead.phone_norm,
              address: lead.address,
              city: lead.city,
              state: lead.state,
              postal_code: lead.postal_code,
              branch_id: lead.branch_id ?? profile?.branch_id ?? null,
              owner_user_id: credited.eddva_user_id,
              created_by: actor.eddva_user_id,
            },
          });
          await tx.crmCustomer.update({
            where: { customer_id: c.customer_id },
            data: {
              customer_no: `CU-${String(c.customer_id).padStart(6, '0')}`,
            },
          });
          if (lead.company) {
            await tx.crmContact.create({
              data: {
                institute_id: inst,
                customer_id: c.customer_id,
                name: lead.name,
                phone: lead.phone,
                email: lead.email,
                is_primary: true,
              },
            });
          }
          customerId = c.customer_id;
        }
      }
      const sale_no = await this.core.nextSaleNo(tx, inst);
      const sale = await tx.crmSale.create({
        data: {
          institute_id: inst,
          sale_no,
          lead_id: id,
          customer_id: customerId,
          user_id: credited.eddva_user_id,
          user_name: credited.user_name,
          branch_id: lead.branch_id ?? profile?.branch_id ?? null,
          amount: dto.won_value,
          sale_date: dateOnly(saleYmd),
          description:
            clean(dto.description) ?? `Converted lead ${lead.lead_no}`,
          created_by: actor.eddva_user_id,
        },
      });
      await tx.crmLead.update({
        where: { lead_id: id },
        data: {
          stage_id: stage.stage_id,
          status: 'won',
          won_value: dto.won_value,
          converted_at: now,
          customer_id: customerId,
          assigned_to: lead.assigned_to ?? credited.eddva_user_id,
          next_follow_up_at: null,
          last_activity_at: now,
        },
      });
      await this.hist(
        tx,
        actor,
        id,
        'converted',
        lead.stage.name,
        stage.name,
        [`Sale ${sale_no} booked for ${dto.won_value}`, dto.note]
          .filter(Boolean)
          .join(' · '),
      );
      await tx.crmTask.updateMany({
        where: { lead_id: id, status: 'pending', type: 'reminder' },
        data: { status: 'cancelled', cancel_reason: 'Lead converted' },
      });
      return { sale, customerId, linkedExisting };
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.LEAD,
      entityId: String(id),
      action: 'convert',
      newStatus: 'won',
      metadata: { sale_id: result.sale.sale_id, won_value: dto.won_value },
    });
    if (credited.eddva_user_id !== actor.eddva_user_id) {
      await this.notifications.notify(
        {
          instituteId: inst,
          entityType: CRM_ENTITY.SALE,
          entityId: result.sale.sale_id,
          eventType: 'sale_booked',
          message: `${lead.name} converted — sale ${result.sale.sale_no} booked in your name`,
        },
        credited.eddva_user_id,
      );
    }
    return {
      ...(await this.get(actor, id)),
      sale_id: result.sale.sale_id,
      sale_no: result.sale.sale_no,
      linked_existing_customer: result.linkedExisting,
    };
  }

  async lose(actor: CrmPlatformUser, id: number, dto: LoseLeadDto) {
    const lead = await this.loadLead(actor, id, undefined, true);
    const inst = actor.institute_id;
    if (lead.status !== 'open' && lead.status !== 'on_hold') {
      throw new BusinessException(
        'LEAD_CLOSED',
        `This lead is already ${lead.status}`,
        { status: lead.status },
        409,
      );
    }
    const reason = clean(dto.lost_reason);
    if (!reason || reason.length < 3) {
      throw new BusinessException(
        'LOST_REASON_REQUIRED',
        'Say why the lead was lost (at least 3 characters)',
      );
    }
    const stage = dto.stage_id
      ? await this.requireStage(inst, dto.stage_id)
      : await this.prisma.crmStage.findFirst({
          where: { institute_id: inst, kind: 'lost', is_active: true },
          orderBy: [{ position: 'asc' }, { stage_id: 'asc' }],
        });
    if (!stage || stage.kind !== 'lost') {
      throw new BusinessException(
        'NO_LOST_STAGE',
        'The pipeline has no active "lost" stage',
      );
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.crmLead.update({
        where: { lead_id: id },
        data: {
          stage_id: stage.stage_id,
          status: 'lost',
          lost_reason: reason,
          lost_at: now,
          next_follow_up_at: null,
        },
      });
      await tx.crmTask.updateMany({
        where: { lead_id: id, status: 'pending' },
        data: { status: 'cancelled', cancel_reason: 'Lead lost' },
      });
      await this.hist(
        tx,
        actor,
        id,
        'lost',
        lead.stage.name,
        stage.name,
        [reason, dto.note].filter(Boolean).join(' · '),
      );
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.LEAD,
      entityId: String(id),
      action: 'lose',
      newStatus: 'lost',
      reason,
    });
    return this.get(actor, id);
  }

  async reopen(actor: CrmPlatformUser, id: number, dto: ReopenLeadDto) {
    const lead = await this.loadLead(actor, id, undefined, true);
    const inst = actor.institute_id;
    if (lead.status !== 'won' && lead.status !== 'lost') {
      throw new BusinessException(
        'NOT_CLOSED',
        'Only a won or lost lead can be reopened',
        { status: lead.status },
      );
    }
    if (lead.status === 'won') {
      const live = await this.prisma.crmSale.count({
        where: { lead_id: id, status: 'active' },
      });
      if (live > 0) {
        throw new BusinessException(
          'LEAD_HAS_SALES',
          'This lead has active sales. Cancel them first if the conversion was a mistake.',
          { active_sales: live },
          409,
        );
      }
    }
    const stage = dto.stage_id
      ? await this.requireStage(inst, dto.stage_id)
      : await this.entryStage(inst);
    if (stage.kind !== 'open') {
      throw new BusinessException(
        'INVALID_STAGE',
        'Reopen into an open (working) stage',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.crmLead.update({
        where: { lead_id: id },
        data: {
          stage_id: stage.stage_id,
          status: 'open',
          won_value: null,
          converted_at: null,
          lost_reason: null,
          lost_at: null,
        },
      });
      await this.hist(
        tx,
        actor,
        id,
        'reopened',
        lead.stage.name,
        stage.name,
        dto.note,
      );
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.LEAD,
      entityId: String(id),
      action: 'reopen',
      oldStatus: lead.status,
      newStatus: 'open',
    });
    return this.get(actor, id);
  }

  async archive(actor: CrmPlatformUser, id: number, archive: boolean) {
    const lead = await this.loadLead(actor, id, undefined, true);
    if (archive === (lead.archived_at !== null)) {
      throw new BusinessException(
        'NO_CHANGE',
        archive ? 'The lead is already archived' : 'The lead is not archived',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.crmLead.update({
        where: { lead_id: id },
        data: { archived_at: archive ? new Date() : null },
      });
      await this.hist(tx, actor, id, archive ? 'archived' : 'restored');
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.LEAD,
      entityId: String(id),
      action: archive ? 'archive' : 'restore',
    });
    return { lead_id: id, archived: archive };
  }

  /** Folds duplicate leads into one record, keeping every activity, task, contact and sale. */
  async merge(actor: CrmPlatformUser, targetId: number, dto: MergeLeadsDto) {
    const target = await this.loadLead(actor, targetId, undefined, true);
    if (target.archived_at)
      throw new BusinessException(
        'INVALID_MERGE',
        'The lead to keep is archived',
      );
    const ids = [...new Set(dto.source_ids)].filter((i) => i !== targetId);
    if (ids.length === 0)
      throw new BusinessException(
        'INVALID_MERGE',
        'Choose at least one other lead to merge',
      );
    const vis = await this.core.visibility(actor);
    const sources: Array<Awaited<ReturnType<CrmLeadsService['loadLead']>>> = [];
    for (const sid of ids) sources.push(await this.loadLead(actor, sid, vis, true));
    for (const s of sources) {
      if (s.archived_at)
        throw new BusinessException(
          'INVALID_MERGE',
          `${s.lead_no} is already archived`,
        );
      if (s.status === 'won') {
        throw new BusinessException(
          'WON_LEAD_CANNOT_MERGE',
          `${s.lead_no} was converted and has revenue booked against it, so it cannot be merged away`,
          { lead_id: s.lead_id },
          409,
        );
      }
    }
    await this.prisma.$transaction(async (tx) => {
      const fill: Prisma.CrmLeadUncheckedUpdateInput = {};
      const keep = { ...target };
      for (const s of sources) {
        await tx.crmActivity.updateMany({
          where: { lead_id: s.lead_id },
          data: { lead_id: targetId },
        });
        await tx.crmTask.updateMany({
          where: { lead_id: s.lead_id },
          data: { lead_id: targetId },
        });
        await tx.crmSale.updateMany({
          where: { lead_id: s.lead_id },
          data: { lead_id: targetId },
        });
        await tx.crmContact.updateMany({
          where: { lead_id: s.lead_id },
          data: { lead_id: targetId, is_primary: false },
        });
        await tx.crmVisit.updateMany({
          where: { lead_id: s.lead_id },
          data: { lead_id: targetId },
        });
        // The kept lead takes over a saved location only if it has none of its own.
        if (!(await tx.crmSite.findUnique({ where: { lead_id: targetId } }))) {
          await tx.crmSite.updateMany({
            where: { lead_id: s.lead_id },
            data: { lead_id: targetId },
          });
        }
        for (const f of [
          'company',
          'phone',
          'alt_phone',
          'email',
          'address',
          'city',
          'state',
          'postal_code',
        ] as const) {
          if (!keep[f] && s[f]) {
            (fill as Record<string, unknown>)[f] = s[f];
            (keep as Record<string, unknown>)[f] = s[f];
            if (f === 'phone') fill.phone_norm = s.phone_norm;
            if (f === 'email') fill.email_norm = s.email_norm;
          }
        }
        if (!keep.source_id && s.source_id) fill.source_id = s.source_id;
        if (s.notes)
          fill.notes = [keep.notes, `[${s.lead_no}] ${s.notes}`]
            .filter(Boolean)
            .join('\n');
        keep.notes = (fill.notes as string | undefined) ?? keep.notes;
        await tx.crmLead.update({
          where: { lead_id: s.lead_id },
          data: {
            archived_at: new Date(),
            merged_into_id: targetId,
            next_follow_up_at: null,
          },
        });
        await this.hist(
          tx,
          actor,
          s.lead_id,
          'merged_into',
          null,
          target.lead_no,
          dto.note,
        );
        await this.hist(
          tx,
          actor,
          targetId,
          'merged',
          s.lead_no,
          target.lead_no,
          [s.name, dto.note].filter(Boolean).join(' · '),
        );
      }
      await tx.crmLead.update({ where: { lead_id: targetId }, data: fill });
      await this.core.refreshLeadFollowUp(tx, targetId);
      const last = await tx.crmActivity.findFirst({
        where: { lead_id: targetId },
        orderBy: { occurred_at: 'desc' },
        select: { occurred_at: true },
      });
      if (last) await this.core.touchLead(tx, targetId, last.occurred_at);
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.LEAD,
      entityId: String(targetId),
      action: 'merge',
      metadata: { merged: sources.map((s) => s.lead_no) },
    });
    return this.get(actor, targetId);
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  async hist(
    db: Db,
    actor: CrmPlatformUser | null,
    leadId: number,
    event: string,
    from?: string | null,
    to?: string | null,
    note?: string | null,
    instituteId?: string,
  ) {
    await db.crmLeadHistory.create({
      data: {
        institute_id: actor?.institute_id ?? instituteId ?? '',
        lead_id: leadId,
        event_type: event,
        from_value: from ?? null,
        to_value: to ?? null,
        note: clean(note),
        actor_id: actor?.eddva_user_id ?? null,
        actor_name: actor?.user_name ?? 'System',
      },
    });
  }

  private assertEditable(lead: { status: string; archived_at: Date | null }) {
    if (lead.archived_at) {
      throw new BusinessException(
        'LEAD_ARCHIVED',
        'This lead is archived. Restore it first.',
        undefined,
        409,
      );
    }
  }

  private validateContact(dto: {
    phone?: string;
    alt_phone?: string;
    email?: string;
  }) {
    for (const k of ['phone', 'alt_phone'] as const) {
      if (dto[k] && !isPlausiblePhone(dto[k])) {
        throw new BusinessException(
          'INVALID_PHONE',
          `${k} must contain 7–15 digits`,
        );
      }
    }
    if (!clean(dto.phone) && !clean(dto.alt_phone) && !clean(dto.email)) {
      throw new BusinessException(
        'INVALID_LEAD',
        'A lead needs a phone number or an e-mail address',
      );
    }
  }

  private async assertLookups(
    inst: string,
    dto: {
      source_id?: number | null;
      category_id?: number | null;
      branch_id?: number | null;
    },
  ) {
    if (dto.source_id) {
      const s = await this.prisma.crmLeadSource.findFirst({
        where: {
          source_id: dto.source_id,
          institute_id: inst,
          is_active: true,
        },
      });
      if (!s)
        throw new BusinessException(
          'INVALID_SOURCE',
          'Unknown or inactive lead source',
        );
    }
    if (dto.category_id) {
      const c = await this.prisma.crmLeadCategory.findFirst({
        where: {
          category_id: dto.category_id,
          institute_id: inst,
          is_active: true,
        },
      });
      if (!c)
        throw new BusinessException(
          'INVALID_CATEGORY',
          'Unknown or inactive lead category',
        );
    }
    if (dto.branch_id) {
      const b = await this.prisma.crmBranch.findFirst({
        where: {
          branch_id: dto.branch_id,
          institute_id: inst,
          is_active: true,
        },
      });
      if (!b)
        throw new BusinessException(
          'INVALID_BRANCH',
          'Unknown or inactive branch',
        );
    }
  }

  private async requireStage(inst: string, id: number) {
    const s = await this.prisma.crmStage.findFirst({
      where: { stage_id: id, institute_id: inst, is_active: true },
    });
    if (!s)
      throw new BusinessException(
        'INVALID_STAGE',
        'Unknown or inactive pipeline stage',
        { stage_id: id },
      );
    return s;
  }

  /** Where a brand-new lead lands: the first active open stage. */
  private async entryStage(inst: string) {
    const s = await this.prisma.crmStage.findFirst({
      where: { institute_id: inst, kind: 'open', is_active: true },
      orderBy: [{ position: 'asc' }, { stage_id: 'asc' }],
    });
    if (!s)
      throw new BusinessException(
        'NO_OPEN_STAGE',
        'The pipeline has no active open stage',
      );
    return s;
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

  private parseYmd(v: string, field: string): Date {
    if (!isYmd(v))
      throw new BusinessException(
        'INVALID_DATE',
        `${field} must be a valid YYYY-MM-DD date`,
      );
    return dateOnly(v);
  }
}
