import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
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
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { CrmAuditService } from '../common/crm-audit.service';
import {
  CRM_ENTITY,
  isUniqueViolation,
  toBool,
  trim,
  emptyToUndefined,
} from '../common/crm-common';
import { CrmCoreService } from '../common/crm-core.service';
import type { CrmActor } from '../common/crm-actor';
import { CrmScopeService } from '../common/crm-scope.service';
import { clean, num } from '../common/crm-logic';
import { dateOnly, isYmd, ymdOf } from '../common/crm-time.util';
import { CrmDynamicRolesService } from '../roles-permissions/crm-dynamic-roles.service';

export class CreateTeamMemberDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(100) user_name: string;
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(60) username: string;
  @IsString() @MinLength(6) @MaxLength(100) password: string;
  @IsInt() role_id: number;
  @IsOptional() @Transform(emptyToUndefined) @IsEmail() user_email?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) phone?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(30)
  employee_code?: string;
  @IsOptional() @IsInt() branch_id?: number;
  @IsOptional() @Transform(trim) @IsString() manager_user_id?: string;
  @IsOptional() @IsInt() commission_plan_id?: number;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'joined_on must be YYYY-MM-DD' })
  joined_on?: string;
}

export class UpdateTeamProfileDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) phone?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(30)
  employee_code?: string;
  /** null clears the value. */
  @IsOptional() branch_id?: number | null;
  @IsOptional() manager_user_id?: string | null;
  @IsOptional() commission_plan_id?: number | null;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'joined_on must be YYYY-MM-DD' })
  joined_on?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() is_active?: boolean;
}

export class SetLoginActiveDto {
  @Transform(toBool) @IsBoolean() is_active: boolean;
}

export class TransferDto {
  @Transform(trim) @IsString() @IsNotEmpty() to_user_id: string;
}

const PERIODS = ['month', 'year'] as const;
export class UpsertTargetDto {
  @Transform(trim) @IsString() @IsNotEmpty() user_id: string;
  @IsEnum(PERIODS) period: (typeof PERIODS)[number];
  @IsInt() @Min(2000) @Max(2100) year: number;
  /** 1–12 for a monthly target; omit for a yearly one. */
  @IsOptional() @IsInt() @Min(1) @Max(12) month?: number;
  @IsOptional() @IsNumber() @Min(0) revenue_target?: number;
  @IsOptional() @IsInt() @Min(0) conversion_target?: number;
  @IsOptional() @IsInt() @Min(0) lead_target?: number;
  @IsOptional() @IsInt() @Min(0) call_target?: number;
  @IsOptional() @IsInt() @Min(0) meeting_target?: number;
}

export class TargetQueryDto {
  @IsOptional() @IsInt() @Min(2000) @Max(2100) year?: number;
  @IsOptional() @IsInt() @Min(1) @Max(12) month?: number;
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
}

/** Salespeople: their login (via the shared RBAC service), branch, manager and commission plan. */
@Injectable()
export class CrmTeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly roles: CrmDynamicRolesService,
    private readonly audit: CrmAuditService,
    private readonly scope: CrmScopeService,
  ) {}

  /** The person must be one the caller may see (a caller kept to a branch only sees their branch's people); otherwise: not found. */
  private async assertPersonVisible(actor: CrmPlatformUser, userId: string): Promise<void> {
    const kept = await this.core.branchKept(actor as CrmActor);
    if (kept && !this.core.canSee(kept, userId)) throw new NotFoundException('That user does not exist in this institute');
  }

  async list(
    actor: CrmPlatformUser,
    opts: { include_inactive?: boolean } = {},
  ) {
    const vis = await this.core.visibility(actor);
    const [logins, profiles, branches, plans, openLeads, pendingTasks] =
      await Promise.all([
        this.prisma.crmUserDynamicRole.findMany({
          where: {
            institute_id: actor.institute_id,
            ...(vis.all ? {} : { eddva_user_id: { in: vis.ids } }),
          },
          include: { role: { select: { name: true } } },
          orderBy: { user_name: 'asc' },
        }),
        this.prisma.crmSalesperson.findMany({
          where: { institute_id: actor.institute_id },
        }),
        this.prisma.crmBranch.findMany({
          where: { institute_id: actor.institute_id },
        }),
        this.prisma.crmCommissionPlan.findMany({
          where: { institute_id: actor.institute_id },
        }),
        this.prisma.crmLead.groupBy({
          by: ['assigned_to'],
          where: {
            institute_id: actor.institute_id,
            status: { in: ['open', 'on_hold'] },
            archived_at: null,
            assigned_to: { not: null },
          },
          _count: { _all: true },
        }),
        this.prisma.crmTask.groupBy({
          by: ['assigned_to'],
          where: { institute_id: actor.institute_id, status: 'pending' },
          _count: { _all: true },
        }),
      ]);
    const pBy = new Map(profiles.map((p) => [p.eddva_user_id, p]));
    const bBy = new Map(branches.map((b) => [b.branch_id, b.name]));
    const planBy = new Map(plans.map((p) => [p.plan_id, p.name]));
    const leadsBy = new Map(
      openLeads.map((r) => [r.assigned_to as string, r._count._all]),
    );
    const tasksBy = new Map(
      pendingTasks.map((r) => [r.assigned_to, r._count._all]),
    );
    const nameBy = new Map(logins.map((l) => [l.eddva_user_id, l.user_name]));
    return logins
      .map((l) => {
        const p = pBy.get(l.eddva_user_id);
        return {
          eddva_user_id: l.eddva_user_id,
          assignment_id: l.id,
          user_name: l.user_name,
          username: l.username,
          user_email: l.user_email,
          role_id: l.role_id,
          role_name: l.role.name,
          login_active: l.is_active,
          phone: p?.phone ?? null,
          employee_code: p?.employee_code ?? null,
          branch_id: p?.branch_id ?? null,
          branch_name: p?.branch_id ? (bBy.get(p.branch_id) ?? null) : null,
          manager_user_id: p?.manager_user_id ?? null,
          manager_name: p?.manager_user_id
            ? (nameBy.get(p.manager_user_id) ?? null)
            : null,
          commission_plan_id: p?.commission_plan_id ?? null,
          commission_plan_name: p?.commission_plan_id
            ? (planBy.get(p.commission_plan_id) ?? null)
            : null,
          joined_on: ymdOf(p?.joined_on),
          sales_active: p?.is_active ?? true,
          has_profile: !!p,
          open_leads: leadsBy.get(l.eddva_user_id) ?? 0,
          pending_tasks: tasksBy.get(l.eddva_user_id) ?? 0,
        };
      })
      .filter(
        (m) => opts.include_inactive || (m.login_active && m.sales_active),
      );
  }

  /** People the actor may hand leads and tasks to: id + name only. */
  async assignable(actor: CrmPlatformUser) {
    const rows = await this.list(actor);
    return rows.map((m) => ({
      eddva_user_id: m.eddva_user_id,
      user_name: m.user_name,
      branch_id: m.branch_id,
    }));
  }

  async create(actor: CrmPlatformUser, dto: CreateTeamMemberDto) {
    if (!this.core.isAdmin(actor)) {
      throw new ForbiddenException(
        'Only an Institute Admin can create sign-in accounts',
      );
    }
    await this.validateLinks(actor.institute_id, null, dto, actor as CrmActor);
    // on a platform sign-in a new salesperson joins the branch the caller works in (named, or their only one), never another
    const newBranch = (actor as CrmActor).platform ? await this.core.branchFor(actor as CrmActor, dto.branch_id) : (dto.branch_id ?? null);
    const eddva_user_id = `crm_${randomUUID()}`;
    const login = await this.roles.assignUser(actor, {
      eddva_user_id,
      user_name: dto.user_name,
      user_email: dto.user_email,
      username: dto.username,
      password: dto.password,
      role_id: dto.role_id,
    });
    const profile = await this.prisma.crmSalesperson.create({
      data: {
        institute_id: actor.institute_id,
        eddva_user_id,
        name: dto.user_name,
        phone: clean(dto.phone),
        employee_code: clean(dto.employee_code),
        branch_id: newBranch,
        manager_user_id: clean(dto.manager_user_id),
        commission_plan_id: dto.commission_plan_id ?? null,
        joined_on: dto.joined_on ? dateOnly(dto.joined_on) : null,
      },
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.SETTINGS,
      entityId: eddva_user_id,
      action: 'team.create',
      metadata: { username: dto.username, role_id: dto.role_id },
    });
    return { login, profile };
  }

  async updateProfile(
    actor: CrmPlatformUser,
    userId: string,
    dto: UpdateTeamProfileDto,
  ) {
    const login = await this.prisma.crmUserDynamicRole.findFirst({
      where: { institute_id: actor.institute_id, eddva_user_id: userId },
    });
    if (!login)
      throw new NotFoundException('That user does not exist in this institute');
    await this.assertPersonVisible(actor, userId);
    await this.core.assertPeopleWritable(actor as CrmActor, [userId]);
    if ((actor as CrmActor).platform && dto.branch_id !== undefined) {
      // an edit never moves a salesperson to another branch on a platform sign-in
      const cur = await this.core.profileOf(actor.institute_id, userId);
      if ((cur?.branch_id ?? null) !== (dto.branch_id ?? null)) {
        throw new UnprocessableEntityException({ message: 'A salesperson cannot be moved to another branch here.', error: 'BRANCH_CHANGE_NOT_ALLOWED' });
      }
    }
    await this.validateLinks(actor.institute_id, userId, dto, actor as CrmActor);
    if (dto.joined_on !== undefined && !isYmd(dto.joined_on)) {
      throw new BusinessException(
        'INVALID_DATE',
        'joined_on is not a valid date',
      );
    }
    const data = {
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      ...(dto.phone !== undefined ? { phone: clean(dto.phone) } : {}),
      ...(dto.employee_code !== undefined
        ? { employee_code: clean(dto.employee_code) }
        : {}),
      ...(dto.branch_id !== undefined ? { branch_id: dto.branch_id } : {}),
      ...(dto.manager_user_id !== undefined
        ? { manager_user_id: clean(dto.manager_user_id) }
        : {}),
      ...(dto.commission_plan_id !== undefined
        ? { commission_plan_id: dto.commission_plan_id }
        : {}),
      ...(dto.joined_on !== undefined
        ? { joined_on: dateOnly(dto.joined_on) }
        : {}),
      ...(dto.is_active !== undefined ? { is_active: dto.is_active } : {}),
    };
    const saved = await this.prisma.crmSalesperson.upsert({
      where: {
        institute_id_eddva_user_id: {
          institute_id: actor.institute_id,
          eddva_user_id: userId,
        },
      },
      create: {
        institute_id: actor.institute_id,
        eddva_user_id: userId,
        name: login.user_name,
        ...data,
      },
      update: data,
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.SETTINGS,
      entityId: userId,
      action: 'team.profile',
      metadata: { changed: Object.keys(dto) },
    });
    return saved;
  }

  async setLoginActive(
    actor: CrmPlatformUser,
    userId: string,
    active: boolean,
  ) {
    if (!this.core.isAdmin(actor)) {
      throw new ForbiddenException(
        'Only an Institute Admin can enable or disable sign-in',
      );
    }
    const login = await this.prisma.crmUserDynamicRole.findFirst({
      where: { institute_id: actor.institute_id, eddva_user_id: userId },
    });
    if (!login)
      throw new NotFoundException('That user does not exist in this institute');
    await this.assertPersonVisible(actor, userId);
    await this.core.assertPeopleWritable(actor as CrmActor, [userId]);
    await this.prisma.crmUserDynamicRole.update({
      where: { id: login.id },
      data: { is_active: active },
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.SETTINGS,
      entityId: userId,
      action: active ? 'team.enable' : 'team.disable',
    });
    const open = await this.prisma.crmLead.count({
      where: {
        institute_id: actor.institute_id,
        assigned_to: userId,
        status: { in: ['open', 'on_hold'] },
        archived_at: null,
      },
    });
    return {
      eddva_user_id: userId,
      login_active: active,
      open_leads_to_reassign: active ? 0 : open,
    };
  }

  /** Hand every open lead and pending task of one salesperson to another (e.g. when someone leaves). */
  async transfer(actor: CrmPlatformUser, fromUserId: string, dto: TransferDto) {
    if (fromUserId === dto.to_user_id) {
      throw new BusinessException(
        'INVALID_TRANSFER',
        'Choose a different salesperson to transfer to',
      );
    }
    await this.assertPersonVisible(actor, fromUserId);
    const to = await this.core.requireSalesperson(
      actor.institute_id,
      dto.to_user_id,
      actor as CrmActor,
    );
    await this.core.assertPeopleWritable(actor as CrmActor, [fromUserId, dto.to_user_id]);
    const toProfile = await this.core.profileOf(
      actor.institute_id,
      to.eddva_user_id,
    );
    const names = await this.core.userNames(actor.institute_id, [fromUserId]);
    return this.prisma.$transaction(async (tx) => {
      const leads = await tx.crmLead.findMany({
        where: {
          institute_id: actor.institute_id,
          assigned_to: fromUserId,
          status: { in: ['open', 'on_hold'] },
          archived_at: null,
        },
        select: { lead_id: true },
      });
      if (leads.length) {
        await tx.crmLead.updateMany({
          where: { lead_id: { in: leads.map((l) => l.lead_id) } },
          data: {
            assigned_to: to.eddva_user_id,
            ...(toProfile?.branch_id ? { branch_id: toProfile.branch_id } : {}),
          },
        });
        await tx.crmLeadHistory.createMany({
          data: leads.map((l) => ({
            institute_id: actor.institute_id,
            lead_id: l.lead_id,
            event_type: 'assigned',
            from_value: names.get(fromUserId) ?? fromUserId,
            to_value: to.user_name,
            note: 'Bulk transfer',
            actor_id: actor.eddva_user_id,
            actor_name: actor.user_name,
          })),
        });
      }
      const tasks = await tx.crmTask.updateMany({
        where: {
          institute_id: actor.institute_id,
          assigned_to: fromUserId,
          status: 'pending',
        },
        data: { assigned_to: to.eddva_user_id, assigned_to_name: to.user_name },
      });
      return {
        leads_transferred: leads.length,
        tasks_transferred: tasks.count,
      };
    });
  }

  private async validateLinks(
    instituteId: string,
    userId: string | null,
    dto: {
      branch_id?: number | null;
      manager_user_id?: string | null;
      commission_plan_id?: number | null;
    },
    actor?: CrmActor,
  ) {
    if (dto.branch_id) {
      const b = await this.prisma.crmBranch.findFirst({
        where: {
          branch_id: dto.branch_id,
          institute_id: instituteId,
          is_active: true,
        },
      });
      if (!b)
        throw new BusinessException(
          'INVALID_BRANCH',
          'Unknown or inactive branch',
        );
    }
    if (dto.commission_plan_id) {
      const p = await this.prisma.crmCommissionPlan.findFirst({
        where: {
          plan_id: dto.commission_plan_id,
          institute_id: instituteId,
          is_active: true,
        },
      });
      if (!p)
        throw new BusinessException(
          'INVALID_PLAN',
          'Unknown or inactive commission plan',
        );
    }
    const manager = dto.manager_user_id ? dto.manager_user_id.trim() : null;
    if (manager) {
      if (manager === userId) {
        throw new BusinessException(
          'INVALID_MANAGER',
          'A salesperson cannot report to themselves',
        );
      }
      await this.core.requireSalesperson(instituteId, manager, actor);
      if (userId) {
        // Walk up from the proposed manager; reaching this user would make a reporting loop.
        let cursor: string | null = manager;
        for (let depth = 0; cursor && depth < 50; depth++) {
          if (cursor === userId) {
            throw new BusinessException(
              'INVALID_MANAGER',
              'That would create a reporting loop',
            );
          }
          cursor = await this.core.managerOf(instituteId, cursor);
        }
      }
    }
  }
}

/** Monthly / yearly targets per salesperson. */
@Injectable()
export class CrmTargetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly audit: CrmAuditService,
  ) {}

  async list(actor: CrmPlatformUser, q: TargetQueryDto) {
    const vis = await this.core.visibility(actor);
    const ids = this.core.narrow(vis, q.user_id);
    const rows = await this.prisma.crmTarget.findMany({
      where: {
        institute_id: actor.institute_id,
        ...(ids ? { user_id: { in: ids } } : {}),
        ...(q.year ? { year: q.year } : {}),
        ...(q.month ? { month: q.month } : {}),
      },
      orderBy: [{ year: 'desc' }, { month: 'asc' }, { user_id: 'asc' }],
    });
    const names = await this.core.userNames(
      actor.institute_id,
      rows.map((r) => r.user_id),
    );
    return rows.map((r) => ({
      ...r,
      revenue_target: num(r.revenue_target),
      user_name: names.get(r.user_id) ?? r.user_id,
    }));
  }

  async upsert(actor: CrmPlatformUser, dto: UpsertTargetDto) {
    if (dto.period === 'month' && !dto.month) {
      throw new BusinessException(
        'INVALID_TARGET',
        'A monthly target needs a month (1–12)',
      );
    }
    if (dto.period === 'year' && dto.month) {
      throw new BusinessException(
        'INVALID_TARGET',
        'A yearly target has no month',
      );
    }
    await this.core.requireSalesperson(actor.institute_id, dto.user_id, actor as CrmActor);
    await this.core.assertPeopleWritable(actor as CrmActor, [dto.user_id]);
    const month = dto.period === 'year' ? 0 : (dto.month as number);
    const values = {
      ...(dto.revenue_target !== undefined
        ? { revenue_target: dto.revenue_target }
        : {}),
      ...(dto.conversion_target !== undefined
        ? { conversion_target: dto.conversion_target }
        : {}),
      ...(dto.lead_target !== undefined
        ? { lead_target: dto.lead_target }
        : {}),
      ...(dto.call_target !== undefined
        ? { call_target: dto.call_target }
        : {}),
      ...(dto.meeting_target !== undefined
        ? { meeting_target: dto.meeting_target }
        : {}),
    };
    try {
      const saved = await this.prisma.crmTarget.upsert({
        where: {
          institute_id_user_id_period_year_month: {
            institute_id: actor.institute_id,
            user_id: dto.user_id,
            period: dto.period,
            year: dto.year,
            month,
          },
        },
        create: {
          institute_id: actor.institute_id,
          user_id: dto.user_id,
          period: dto.period,
          year: dto.year,
          month,
          ...values,
        },
        update: values,
      });
      await this.audit.log(actor, {
        entityType: CRM_ENTITY.TARGET,
        entityId: String(saved.target_id),
        action: 'upsert',
        metadata: {
          user_id: dto.user_id,
          period: dto.period,
          year: dto.year,
          month,
          ...values,
        },
      });
      return { ...saved, revenue_target: num(saved.revenue_target) };
    } catch (err) {
      if (isUniqueViolation(err))
        throw new BusinessException('TARGET_EXISTS', 'Target already exists');
      throw err;
    }
  }

  async remove(actor: CrmPlatformUser, id: number) {
    const row = await this.prisma.crmTarget.findFirst({
      where: { target_id: id, institute_id: actor.institute_id },
    });
    if (!row) throw new NotFoundException(`Target #${id} not found`);
    const kept = await this.core.branchKept(actor as CrmActor);
    if (kept && !this.core.canSee(kept, row.user_id)) throw new NotFoundException(`Target #${id} not found`);
    await this.core.assertPeopleWritable(actor as CrmActor, [row.user_id]);
    await this.prisma.crmTarget.delete({ where: { target_id: id } });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.TARGET,
      entityId: String(id),
      action: 'delete',
    });
    return { deleted: true };
  }
}
