import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { CrmAuditService } from '../common/crm-audit.service';
import {
  CRM_ENTITY,
  isUniqueViolation,
  toBool,
  trim,
} from '../common/crm-common';
import { CrmCoreService } from '../common/crm-core.service';
import type { CrmActor } from '../common/crm-actor';
import { CrmNotificationService } from '../common/crm-notification.service';
import {
  CommissionPlanLike,
  Slab,
  achievementPct,
  computeCommission,
  num,
  slabProblem,
} from '../common/crm-logic';
import { dateOnly, monthYmdBounds } from '../common/crm-time.util';

const MODES = ['flat', 'slab'] as const;

export class SlabDto {
  /** Upper bound of this bracket of monthly revenue; null / omitted on the last slab. */
  @IsOptional() @IsNumber() @Min(0) upto?: number | null;
  @IsNumber() @Min(0) @Max(100) percent: number;
}

export class CommissionPlanDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @IsEnum(MODES) mode: (typeof MODES)[number];
  @IsOptional() @IsNumber() @Min(0) @Max(100) flat_percent?: number;
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SlabDto)
  slabs?: SlabDto[];
  @IsOptional() @IsNumber() @Min(0) @Max(1000) min_achievement_pct?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1000) bonus_threshold_pct?:
    number | null;
  @IsOptional() @IsNumber() @Min(0) @Max(100) bonus_percent?: number;
  @IsOptional() @Transform(toBool) @IsBoolean() is_active?: boolean;
}

export class UpdateCommissionPlanDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;
  @IsOptional() @IsEnum(MODES) mode?: (typeof MODES)[number];
  @IsOptional() @IsNumber() @Min(0) @Max(100) flat_percent?: number;
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SlabDto)
  slabs?: SlabDto[];
  @IsOptional() @IsNumber() @Min(0) @Max(1000) min_achievement_pct?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1000) bonus_threshold_pct?:
    number | null;
  @IsOptional() @IsNumber() @Min(0) @Max(100) bonus_percent?: number;
  @IsOptional() @Transform(toBool) @IsBoolean() is_active?: boolean;
}

export class CalculateCommissionDto {
  @IsInt() @Min(2000) @Max(2100) year: number;
  @IsInt() @Min(1) @Max(12) month: number;
  /** Limit to these salespeople (default: everyone with a plan whom the caller may see). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  user_ids?: string[];
}

export class CommissionQueryDto {
  @IsOptional() @IsInt() @Min(2000) @Max(2100) year?: number;
  @IsOptional() @IsInt() @Min(1) @Max(12) month?: number;
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
  @IsOptional() @IsEnum(['draft', 'approved', 'paid']) status?:
    'draft' | 'approved' | 'paid';
}

export class CommissionIdsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  ids: number[];
}

export class PayCommissionDto extends CommissionIdsDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  payment_reference?: string;
}

/** Slabs as stored: every slab has an explicit `upto` (null on the open-ended last one). */
function normaliseSlabs(slabs: SlabDto[] | undefined): Prisma.InputJsonValue {
  return (slabs ?? []).map((s) => ({
    upto: s.upto ?? null,
    percent: s.percent,
  }));
}

function planLike(p: {
  mode: string;
  flat_percent: unknown;
  slabs: unknown;
  min_achievement_pct: unknown;
  bonus_threshold_pct: unknown;
  bonus_percent: unknown;
}): CommissionPlanLike {
  return {
    mode: p.mode as 'flat' | 'slab',
    flat_percent: num(p.flat_percent),
    slabs: Array.isArray(p.slabs) ? (p.slabs as Slab[]) : [],
    min_achievement_pct: num(p.min_achievement_pct),
    bonus_threshold_pct:
      p.bonus_threshold_pct === null ? null : num(p.bonus_threshold_pct),
    bonus_percent: num(p.bonus_percent),
  };
}

const presentPlan = (p: Prisma.CrmCommissionPlanGetPayload<object>) => ({
  ...p,
  flat_percent: num(p.flat_percent),
  min_achievement_pct: num(p.min_achievement_pct),
  bonus_threshold_pct:
    p.bonus_threshold_pct === null ? null : num(p.bonus_threshold_pct),
  bonus_percent: num(p.bonus_percent),
});

const presentStatement = (c: Prisma.CrmCommissionGetPayload<object>) => ({
  ...c,
  sales_amount: num(c.sales_amount),
  target_amount: num(c.target_amount),
  achievement_pct: c.achievement_pct === null ? null : num(c.achievement_pct),
  commission_amount: num(c.commission_amount),
  bonus_amount: num(c.bonus_amount),
  total_amount: num(c.total_amount),
});

/** Commission plans and the monthly statements calculated from booked sales. */
@Injectable()
export class CrmCommissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly audit: CrmAuditService,
    private readonly notifications: CrmNotificationService,
  ) {}

  // ── Plans ─────────────────────────────────────────────────────────────────

  async listPlans(instituteId: string) {
    const rows = await this.prisma.crmCommissionPlan.findMany({
      where: { institute_id: instituteId },
      orderBy: { name: 'asc' },
      include: { _count: { select: { salespeople: true } } },
    });
    return rows.map(({ _count, ...p }) => ({
      ...presentPlan(p),
      salesperson_count: _count.salespeople,
    }));
  }

  async createPlan(actor: CrmPlatformUser, dto: CommissionPlanDto) {
    this.validatePlan(dto);
    try {
      const p = await this.prisma.crmCommissionPlan.create({
        data: {
          institute_id: actor.institute_id,
          name: dto.name,
          mode: dto.mode,
          flat_percent: dto.mode === 'flat' ? (dto.flat_percent ?? 0) : 0,
          slabs: dto.mode === 'slab' ? normaliseSlabs(dto.slabs) : [],
          min_achievement_pct: dto.min_achievement_pct ?? 0,
          bonus_threshold_pct: dto.bonus_threshold_pct ?? null,
          bonus_percent: dto.bonus_percent ?? 0,
          is_active: dto.is_active ?? true,
        },
      });
      return presentPlan(p);
    } catch (err) {
      if (isUniqueViolation(err))
        throw new BusinessException(
          'PLAN_EXISTS',
          'A commission plan with this name already exists',
          undefined,
          409,
        );
      throw err;
    }
  }

  async updatePlan(
    actor: CrmPlatformUser,
    id: number,
    dto: UpdateCommissionPlanDto,
  ) {
    const cur = await this.prisma.crmCommissionPlan.findFirst({
      where: { plan_id: id, institute_id: actor.institute_id },
    });
    if (!cur) throw new NotFoundException(`Commission plan #${id} not found`);
    const merged = {
      name: dto.name ?? cur.name,
      mode: dto.mode ?? cur.mode,
      flat_percent: dto.flat_percent ?? num(cur.flat_percent),
      slabs: dto.slabs ?? (cur.slabs as unknown as SlabDto[]),
      min_achievement_pct:
        dto.min_achievement_pct ?? num(cur.min_achievement_pct),
      bonus_threshold_pct:
        dto.bonus_threshold_pct !== undefined
          ? dto.bonus_threshold_pct
          : cur.bonus_threshold_pct === null
            ? null
            : num(cur.bonus_threshold_pct),
      bonus_percent: dto.bonus_percent ?? num(cur.bonus_percent),
    };
    this.validatePlan(merged);
    try {
      const p = await this.prisma.crmCommissionPlan.update({
        where: { plan_id: id },
        data: {
          name: merged.name,
          mode: merged.mode,
          flat_percent: merged.mode === 'flat' ? merged.flat_percent : 0,
          slabs: merged.mode === 'slab' ? normaliseSlabs(merged.slabs) : [],
          min_achievement_pct: merged.min_achievement_pct,
          bonus_threshold_pct: merged.bonus_threshold_pct,
          bonus_percent: merged.bonus_percent,
          ...(dto.is_active !== undefined ? { is_active: dto.is_active } : {}),
        },
      });
      await this.audit.log(actor, {
        entityType: CRM_ENTITY.COMMISSION,
        entityId: `plan:${id}`,
        action: 'plan.update',
        metadata: { changed: Object.keys(dto) },
      });
      return presentPlan(p);
    } catch (err) {
      if (isUniqueViolation(err))
        throw new BusinessException(
          'PLAN_EXISTS',
          'A commission plan with this name already exists',
          undefined,
          409,
        );
      throw err;
    }
  }

  async deletePlan(actor: CrmPlatformUser, id: number) {
    const cur = await this.prisma.crmCommissionPlan.findFirst({
      where: { plan_id: id, institute_id: actor.institute_id },
    });
    if (!cur) throw new NotFoundException(`Commission plan #${id} not found`);
    const used = await this.prisma.crmSalesperson.count({
      where: { commission_plan_id: id },
    });
    if (used > 0) {
      throw new BusinessException(
        'PLAN_IN_USE',
        `${used} salesperson(s) are on this plan. Move them to another plan or deactivate it.`,
        { salespeople: used },
        409,
      );
    }
    await this.prisma.crmCommissionPlan.delete({ where: { plan_id: id } });
    return { deleted: true };
  }

  private validatePlan(p: {
    mode: string;
    flat_percent?: number;
    slabs?: SlabDto[];
    bonus_threshold_pct?: number | null;
    bonus_percent?: number;
  }) {
    if (p.mode === 'slab') {
      const problem = slabProblem(
        (p.slabs ?? []).map((s) => ({
          upto: s.upto ?? null,
          percent: s.percent,
        })),
      );
      if (problem) throw new BusinessException('INVALID_SLABS', problem);
    } else if (p.flat_percent === undefined) {
      throw new BusinessException(
        'INVALID_PLAN',
        'A flat plan needs flat_percent',
      );
    }
    if (
      (p.bonus_percent ?? 0) > 0 &&
      (p.bonus_threshold_pct === null || p.bonus_threshold_pct === undefined)
    ) {
      throw new BusinessException(
        'INVALID_PLAN',
        'Set bonus_threshold_pct (the achievement % that earns the bonus) when bonus_percent is set',
      );
    }
  }

  // ── Statements ────────────────────────────────────────────────────────────

  async list(actor: CrmPlatformUser, q: CommissionQueryDto) {
    const vis = await this.core.visibility(actor);
    const ids = this.core.narrow(
      vis,
      q.user_id === 'me' ? actor.eddva_user_id : q.user_id,
    );
    const rows = await this.prisma.crmCommission.findMany({
      where: {
        institute_id: actor.institute_id,
        ...(ids ? { user_id: { in: ids } } : {}),
        ...(q.year ? { year: q.year } : {}),
        ...(q.month ? { month: q.month } : {}),
        ...(q.status ? { status: q.status } : {}),
      },
      orderBy: [{ year: 'desc' }, { month: 'desc' }, { user_name: 'asc' }],
      take: 1000,
    });
    return rows.map(presentStatement);
  }

  /** Works out each salesperson's commission for the month and stores it as a draft statement. */
  async calculate(actor: CrmPlatformUser, dto: CalculateCommissionDto) {
    const inst = actor.institute_id;
    const settings = await this.core.settings(inst);
    const today = new Date();
    const ym = dto.year * 12 + dto.month;
    const nowYm = today.getUTCFullYear() * 12 + (today.getUTCMonth() + 1);
    if (ym > nowYm)
      throw new BusinessException(
        'FUTURE_PERIOD',
        'Commission cannot be calculated for a future month',
      );
    void settings;
    const vis = await this.core.visibility(actor);
    const profiles = await this.prisma.crmSalesperson.findMany({
      where: {
        institute_id: inst,
        is_active: true,
        commission_plan_id: { not: null },
        ...(dto.user_ids ? { eddva_user_id: { in: dto.user_ids } } : {}),
        ...(vis.all
          ? {}
          : {
              eddva_user_id: {
                in: dto.user_ids
                  ? dto.user_ids.filter((i) => vis.ids.includes(i))
                  : vis.ids,
              },
            }),
      },
    });
    const plans = new Map(
      (
        await this.prisma.crmCommissionPlan.findMany({
          where: { institute_id: inst },
        })
      ).map((p) => [p.plan_id, p]),
    );
    const b = monthYmdBounds(dto.year, dto.month);
    const names = await this.core.userNames(
      inst,
      profiles.map((p) => p.eddva_user_id),
    );
    await this.core.assertPeopleWritable(actor as CrmActor, profiles.map((p) => p.eddva_user_id));
    const generated: unknown[] = [];
    const skipped: Array<{
      user_id: string;
      user_name: string;
      reason: string;
    }> = [];
    for (const p of profiles) {
      const userName = names.get(p.eddva_user_id) ?? p.name;
      const plan = p.commission_plan_id
        ? plans.get(p.commission_plan_id)
        : undefined;
      if (!plan || !plan.is_active) {
        skipped.push({
          user_id: p.eddva_user_id,
          user_name: userName,
          reason: 'Commission plan is missing or inactive',
        });
        continue;
      }
      const existing = await this.prisma.crmCommission.findUnique({
        where: {
          institute_id_user_id_year_month: {
            institute_id: inst,
            user_id: p.eddva_user_id,
            year: dto.year,
            month: dto.month,
          },
        },
      });
      if (existing && existing.status !== 'draft') {
        skipped.push({
          user_id: p.eddva_user_id,
          user_name: userName,
          reason: `Already ${existing.status}`,
        });
        continue;
      }
      const [rev, target] = await Promise.all([
        this.prisma.crmSale.aggregate({
          where: {
            institute_id: inst,
            user_id: p.eddva_user_id,
            status: 'active',
            sale_date: { gte: dateOnly(b.from), lte: dateOnly(b.to) },
          },
          _sum: { amount: true },
        }),
        this.prisma.crmTarget.findFirst({
          where: {
            institute_id: inst,
            user_id: p.eddva_user_id,
            period: 'month',
            year: dto.year,
            month: dto.month,
          },
          select: { revenue_target: true },
        }),
      ]);
      const revenue = num(rev._sum.amount);
      const targetAmt = num(target?.revenue_target);
      const res = computeCommission(revenue, targetAmt, planLike(plan));
      const data = {
        user_name: userName,
        plan_id: plan.plan_id,
        plan_name: plan.name,
        sales_amount: revenue,
        target_amount: targetAmt,
        achievement_pct: achievementPct(revenue, targetAmt),
        commission_amount: res.commission_amount,
        bonus_amount: res.bonus_amount,
        total_amount: res.total_amount,
        breakdown: (res.note
          ? [{ label: res.note, base: 0, percent: 0, amount: 0 }]
          : res.breakdown) as unknown as Prisma.InputJsonValue,
        generated_at: new Date(),
      };
      const row = await this.prisma.crmCommission.upsert({
        where: {
          institute_id_user_id_year_month: {
            institute_id: inst,
            user_id: p.eddva_user_id,
            year: dto.year,
            month: dto.month,
          },
        },
        create: {
          institute_id: inst,
          user_id: p.eddva_user_id,
          year: dto.year,
          month: dto.month,
          ...data,
        },
        update: data,
      });
      generated.push(presentStatement(row));
    }
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.COMMISSION,
      entityId: `${dto.year}-${dto.month}`,
      action: 'calculate',
      metadata: { generated: generated.length, skipped: skipped.length },
    });
    return { year: dto.year, month: dto.month, generated, skipped };
  }

  async approve(actor: CrmPlatformUser, dto: CommissionIdsDto) {
    const vis = await this.core.visibility(actor);
    const rows = await this.statementsFor(actor, dto.ids, vis);
    await this.core.assertPeopleWritable(actor as CrmActor, rows.map((r) => r.user_id));
    const approved: number[] = [];
    const skipped: Array<{ commission_id: number; reason: string }> = [];
    for (const r of rows) {
      if (r.status !== 'draft') {
        skipped.push({
          commission_id: r.commission_id,
          reason: `Already ${r.status}`,
        });
        continue;
      }
      if (r.user_id === actor.eddva_user_id && !this.core.isAdmin(actor)) {
        skipped.push({
          commission_id: r.commission_id,
          reason: 'You cannot approve your own commission',
        });
        continue;
      }
      const claimed = await this.prisma.crmCommission.updateMany({
        where: { commission_id: r.commission_id, status: 'draft' },
        data: {
          status: 'approved',
          approved_by: actor.eddva_user_id,
          approved_at: new Date(),
        },
      });
      if (claimed.count) {
        approved.push(r.commission_id);
        await this.notifications.notify(
          {
            instituteId: actor.institute_id,
            entityType: CRM_ENTITY.COMMISSION,
            entityId: r.commission_id,
            eventType: 'commission_approved',
            message: `Your ${r.year}-${String(r.month).padStart(2, '0')} commission of ${num(r.total_amount)} was approved`,
          },
          r.user_id,
        );
      }
    }
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.COMMISSION,
      entityId: 'bulk',
      action: 'approve',
      metadata: { approved },
    });
    return { approved, skipped };
  }

  /** Send an approved (but unpaid) statement back to draft so its sales can be corrected. */
  async reopen(actor: CrmPlatformUser, dto: CommissionIdsDto) {
    const vis = await this.core.visibility(actor);
    const rows = await this.statementsFor(actor, dto.ids, vis);
    await this.core.assertPeopleWritable(actor as CrmActor, rows.map((r) => r.user_id));
    const reopened: number[] = [];
    const skipped: Array<{ commission_id: number; reason: string }> = [];
    for (const r of rows) {
      if (r.status !== 'approved') {
        skipped.push({
          commission_id: r.commission_id,
          reason:
            r.status === 'paid'
              ? 'Already paid — it cannot be reopened'
              : 'Not approved',
        });
        continue;
      }
      await this.prisma.crmCommission.update({
        where: { commission_id: r.commission_id },
        data: { status: 'draft', approved_by: null, approved_at: null },
      });
      reopened.push(r.commission_id);
    }
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.COMMISSION,
      entityId: 'bulk',
      action: 'reopen',
      metadata: { reopened },
    });
    return { reopened, skipped };
  }

  async pay(actor: CrmPlatformUser, dto: PayCommissionDto) {
    const vis = await this.core.visibility(actor);
    const rows = await this.statementsFor(actor, dto.ids, vis);
    await this.core.assertPeopleWritable(actor as CrmActor, rows.map((r) => r.user_id));
    const paid: number[] = [];
    const skipped: Array<{ commission_id: number; reason: string }> = [];
    for (const r of rows) {
      if (r.status !== 'approved') {
        skipped.push({
          commission_id: r.commission_id,
          reason: r.status === 'paid' ? 'Already paid' : 'Approve it first',
        });
        continue;
      }
      const claimed = await this.prisma.crmCommission.updateMany({
        where: { commission_id: r.commission_id, status: 'approved' },
        data: {
          status: 'paid',
          paid_by: actor.eddva_user_id,
          paid_at: new Date(),
          payment_reference: dto.payment_reference?.trim() || null,
        },
      });
      if (claimed.count) {
        paid.push(r.commission_id);
        await this.notifications.notify(
          {
            instituteId: actor.institute_id,
            entityType: CRM_ENTITY.COMMISSION,
            entityId: r.commission_id,
            eventType: 'commission_paid',
            message: `Your ${r.year}-${String(r.month).padStart(2, '0')} commission of ${num(r.total_amount)} has been paid`,
          },
          r.user_id,
        );
      }
    }
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.COMMISSION,
      entityId: 'bulk',
      action: 'pay',
      metadata: { paid },
    });
    return { paid, skipped };
  }

  private async statementsFor(
    actor: CrmPlatformUser,
    ids: number[],
    vis: Awaited<ReturnType<CrmCoreService['visibility']>>,
  ) {
    const rows = await this.prisma.crmCommission.findMany({
      where: { institute_id: actor.institute_id, commission_id: { in: ids } },
    });
    if (rows.length !== new Set(ids).size) {
      throw new NotFoundException(
        'One or more commission statements were not found',
      );
    }
    for (const r of rows) {
      if (!this.core.canSee(vis, r.user_id))
        throw new NotFoundException(`Commission #${r.commission_id} not found`);
    }
    return rows;
  }
}
