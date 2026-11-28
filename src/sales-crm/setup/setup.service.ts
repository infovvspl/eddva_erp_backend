import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ArrayNotEmpty,
  IsArray,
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
import { clean } from '../common/crm-logic';
import { isValidTimeZone } from '../common/crm-time.util';
import type { CrmActor } from '../common/crm-actor';
import { CrmScopeService } from '../common/crm-scope.service';

// ── DTOs ────────────────────────────────────────────────────────────────────

export class BranchDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @Transform(trim)
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,12}$/, {
    message: 'code must be 1–12 letters, digits, dashes or underscores',
  })
  code: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) city?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) address?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() is_active?: boolean;
}
export class UpdateBranchDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,12}$/, {
    message: 'code must be 1–12 letters, digits, dashes or underscores',
  })
  code?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) city?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) address?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() is_active?: boolean;
}

export class NamedDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(80) name: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20) color?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() is_active?: boolean;
}
export class UpdateNamedDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20) color?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() is_active?: boolean;
}

const STAGE_KINDS = ['open', 'won', 'lost'] as const;
export class StageDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(60) name: string;
  @IsOptional() @IsEnum(STAGE_KINDS) kind?: (typeof STAGE_KINDS)[number];
  @IsOptional() @IsInt() @Min(0) @Max(99) probability?: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20) color?: string;
}
export class UpdateStageDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name?: string;
  @IsOptional() @IsEnum(STAGE_KINDS) kind?: (typeof STAGE_KINDS)[number];
  @IsOptional() @IsInt() @Min(0) @Max(100) probability?: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20) color?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() is_active?: boolean;
}
export class ReorderStagesDto {
  @IsArray() @ArrayNotEmpty() @IsInt({ each: true }) stage_ids: number[];
}

export class UpdateSettingsDto {
  @IsOptional() @Transform(trim) @IsString() timezone?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^[A-Z0-9]{1,6}$/, {
    message: 'prefix must be 1–6 capital letters or digits',
  })
  lead_prefix?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(/^[A-Z0-9]{1,6}$/, {
    message: 'prefix must be 1–6 capital letters or digits',
  })
  sale_prefix?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() duplicate_check?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(10080) default_reminder_minutes?: number;
  @IsOptional() @IsInt() @Min(1) @Max(720) escalation_l1_hours?: number;
  @IsOptional() @IsInt() @Min(1) @Max(2160) escalation_l2_hours?: number;
  @IsOptional() @IsInt() @Min(1) @Max(365) stale_lead_days?: number;
}

// ── Service ─────────────────────────────────────────────────────────────────

/** Master data the rest of the CRM hangs off: branches, sources, categories, pipeline stages and settings. */
@Injectable()
export class CrmSetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly audit: CrmAuditService,
    private readonly scope: CrmScopeService,
  ) {}

  // Settings
  async getSettings(instituteId: string) {
    return this.core.settings(instituteId);
  }

  async updateSettings(actor: CrmPlatformUser, dto: UpdateSettingsDto) {
    const cur = await this.core.settings(actor.institute_id);
    if (dto.timezone !== undefined && !isValidTimeZone(dto.timezone)) {
      throw new BusinessException(
        'INVALID_TIMEZONE',
        `"${dto.timezone}" is not a known time zone`,
      );
    }
    const l1 = dto.escalation_l1_hours ?? cur.escalation_l1_hours;
    const l2 = dto.escalation_l2_hours ?? cur.escalation_l2_hours;
    if (l2 < l1) {
      throw new BusinessException(
        'INVALID_ESCALATION',
        'The administrator escalation time must not be earlier than the manager escalation time',
        { escalation_l1_hours: l1, escalation_l2_hours: l2 },
      );
    }
    const saved = await this.prisma.crmSetting.update({
      where: { institute_id: actor.institute_id },
      data: { ...dto },
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.SETTINGS,
      entityId: String(saved.setting_id),
      action: 'update',
      metadata: { changed: Object.keys(dto) },
    });
    return saved;
  }

  // Branches
  /**
   * The branches. On a platform sign-in they are the ERP branches the person reaches (each is mirrored here on first use): branches are
   * managed on the platform, so none is made, renamed or deleted from here.
   */
  async listBranches(who: CrmActor | string) {
    const instituteId = typeof who === 'string' ? who : who.institute_id;
    let only: { branch_id: { in: number[] } } | undefined;
    if (typeof who !== 'string' && who.platform) {
      const r = await this.scope.reachOf(who);
      if (r.unrestricted) await this.scope.ensureMirrors(who);
      else only = { branch_id: { in: r.ids } };
    }
    const rows = await this.prisma.crmBranch.findMany({
      where: { institute_id: instituteId, ...(only ?? {}) },
      orderBy: { name: 'asc' },
      include: {
        _count: { select: { leads: true, salespeople: true, sales: true } },
      },
    });
    return rows.map(({ _count, ...b }) => ({
      ...b,
      lead_count: _count.leads,
      salesperson_count: _count.salespeople,
      sale_count: _count.sales,
    }));
  }

  async createBranch(actor: CrmPlatformUser, dto: BranchDto) {
    try {
      return await this.prisma.crmBranch.create({
        data: {
          institute_id: actor.institute_id,
          name: dto.name,
          code: dto.code.toUpperCase(),
          city: clean(dto.city),
          address: clean(dto.address),
          is_active: dto.is_active ?? true,
        },
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(
          'A branch with this name or code already exists',
        );
      }
      throw err;
    }
  }

  async updateBranch(actor: CrmPlatformUser, id: number, dto: UpdateBranchDto) {
    await this.findBranch(actor.institute_id, id);
    try {
      return await this.prisma.crmBranch.update({
        where: { branch_id: id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.code !== undefined ? { code: dto.code.toUpperCase() } : {}),
          ...(dto.city !== undefined ? { city: clean(dto.city) } : {}),
          ...(dto.address !== undefined ? { address: clean(dto.address) } : {}),
          ...(dto.is_active !== undefined ? { is_active: dto.is_active } : {}),
        },
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(
          'A branch with this name or code already exists',
        );
      }
      throw err;
    }
  }

  async deleteBranch(actor: CrmPlatformUser, id: number) {
    await this.findBranch(actor.institute_id, id);
    const [leads, people, sales] = await Promise.all([
      this.prisma.crmLead.count({ where: { branch_id: id } }),
      this.prisma.crmSalesperson.count({ where: { branch_id: id } }),
      this.prisma.crmSale.count({ where: { branch_id: id } }),
    ]);
    if (leads + people + sales > 0) {
      throw new BusinessException(
        'BRANCH_IN_USE',
        'This branch has leads, salespeople or sales attached. Deactivate it instead of deleting it.',
        { leads, salespeople: people, sales },
        409,
      );
    }
    await this.prisma.crmBranch.delete({ where: { branch_id: id } });
    return { deleted: true };
  }

  private async findBranch(instituteId: string, id: number) {
    const b = await this.prisma.crmBranch.findFirst({
      where: { branch_id: id, institute_id: instituteId },
    });
    if (!b) throw new NotFoundException(`Branch #${id} not found`);
    return b;
  }

  // Lead sources
  async listSources(instituteId: string) {
    await this.core.settings(instituteId);
    const rows = await this.prisma.crmLeadSource.findMany({
      where: { institute_id: instituteId },
      orderBy: { name: 'asc' },
      include: { _count: { select: { leads: true } } },
    });
    return rows.map(({ _count, ...s }) => ({ ...s, lead_count: _count.leads }));
  }

  async createSource(actor: CrmPlatformUser, dto: NamedDto) {
    try {
      return await this.prisma.crmLeadSource.create({
        data: {
          institute_id: actor.institute_id,
          name: dto.name,
          is_active: dto.is_active ?? true,
        },
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new ConflictException(
          'A lead source with this name already exists',
        );
      throw err;
    }
  }

  async updateSource(actor: CrmPlatformUser, id: number, dto: UpdateNamedDto) {
    const row = await this.prisma.crmLeadSource.findFirst({
      where: { source_id: id, institute_id: actor.institute_id },
    });
    if (!row) throw new NotFoundException(`Lead source #${id} not found`);
    try {
      return await this.prisma.crmLeadSource.update({
        where: { source_id: id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.is_active !== undefined ? { is_active: dto.is_active } : {}),
        },
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new ConflictException(
          'A lead source with this name already exists',
        );
      throw err;
    }
  }

  async deleteSource(actor: CrmPlatformUser, id: number) {
    const row = await this.prisma.crmLeadSource.findFirst({
      where: { source_id: id, institute_id: actor.institute_id },
    });
    if (!row) throw new NotFoundException(`Lead source #${id} not found`);
    const used = await this.prisma.crmLead.count({ where: { source_id: id } });
    if (used > 0) {
      throw new BusinessException(
        'SOURCE_IN_USE',
        `${used} lead(s) use this source. Deactivate it instead of deleting it.`,
        { leads: used },
        409,
      );
    }
    await this.prisma.crmLeadSource.delete({ where: { source_id: id } });
    return { deleted: true };
  }

  // Lead categories
  async listCategories(instituteId: string) {
    await this.core.settings(instituteId);
    const rows = await this.prisma.crmLeadCategory.findMany({
      where: { institute_id: instituteId },
      orderBy: { name: 'asc' },
      include: { _count: { select: { leads: true } } },
    });
    return rows.map(({ _count, ...c }) => ({ ...c, lead_count: _count.leads }));
  }

  async createCategory(actor: CrmPlatformUser, dto: NamedDto) {
    try {
      return await this.prisma.crmLeadCategory.create({
        data: {
          institute_id: actor.institute_id,
          name: dto.name,
          color: clean(dto.color),
          is_active: dto.is_active ?? true,
        },
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new ConflictException(
          'A lead category with this name already exists',
        );
      throw err;
    }
  }

  async updateCategory(
    actor: CrmPlatformUser,
    id: number,
    dto: UpdateNamedDto,
  ) {
    const row = await this.prisma.crmLeadCategory.findFirst({
      where: { category_id: id, institute_id: actor.institute_id },
    });
    if (!row) throw new NotFoundException(`Lead category #${id} not found`);
    try {
      return await this.prisma.crmLeadCategory.update({
        where: { category_id: id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.color !== undefined ? { color: clean(dto.color) } : {}),
          ...(dto.is_active !== undefined ? { is_active: dto.is_active } : {}),
        },
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new ConflictException(
          'A lead category with this name already exists',
        );
      throw err;
    }
  }

  async deleteCategory(actor: CrmPlatformUser, id: number) {
    const row = await this.prisma.crmLeadCategory.findFirst({
      where: { category_id: id, institute_id: actor.institute_id },
    });
    if (!row) throw new NotFoundException(`Lead category #${id} not found`);
    const used = await this.prisma.crmLead.count({
      where: { category_id: id },
    });
    if (used > 0) {
      throw new BusinessException(
        'CATEGORY_IN_USE',
        `${used} lead(s) use this category. Deactivate it instead of deleting it.`,
        { leads: used },
        409,
      );
    }
    await this.prisma.crmLeadCategory.delete({ where: { category_id: id } });
    return { deleted: true };
  }

  // Pipeline stages
  async listStages(instituteId: string, includeInactive = true) {
    await this.core.settings(instituteId);
    const rows = await this.prisma.crmStage.findMany({
      where: {
        institute_id: instituteId,
        ...(includeInactive ? {} : { is_active: true }),
      },
      orderBy: [{ position: 'asc' }, { stage_id: 'asc' }],
      include: { _count: { select: { leads: true } } },
    });
    return rows.map(({ _count, ...s }) => ({ ...s, lead_count: _count.leads }));
  }

  async createStage(actor: CrmPlatformUser, dto: StageDto) {
    await this.core.settings(actor.institute_id);
    const kind = dto.kind ?? 'open';
    const probability =
      kind === 'won' ? 100 : kind === 'lost' ? 0 : (dto.probability ?? 50);
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const all = await tx.crmStage.findMany({
          where: { institute_id: actor.institute_id },
          orderBy: [{ position: 'asc' }, { stage_id: 'asc' }],
        });
        const row = await tx.crmStage.create({
          data: {
            institute_id: actor.institute_id,
            name: dto.name,
            kind,
            probability,
            color: clean(dto.color),
            position: 0,
          },
        });
        // New open stages slot in just before the first closing stage; closing ones go last.
        const firstClosing = all.findIndex((s) => s.kind !== 'open');
        const index =
          kind === 'open' && firstClosing >= 0 ? firstClosing : all.length;
        const order = all.map((s) => s.stage_id);
        order.splice(index, 0, row.stage_id);
        await this.renumber(tx, order);
        return row;
      });
      await this.audit.log(actor, {
        entityType: CRM_ENTITY.STAGE,
        entityId: String(created.stage_id),
        action: 'create',
        newStatus: created.name,
      });
      return this.prisma.crmStage.findUniqueOrThrow({
        where: { stage_id: created.stage_id },
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new ConflictException('A stage with this name already exists');
      throw err;
    }
  }

  async updateStage(actor: CrmPlatformUser, id: number, dto: UpdateStageDto) {
    const cur = await this.findStage(actor.institute_id, id);
    const kind = dto.kind ?? cur.kind;
    if (kind !== cur.kind) {
      const inUse = await this.prisma.crmLead.count({
        where: { stage_id: id },
      });
      if (inUse > 0) {
        throw new BusinessException(
          'STAGE_IN_USE',
          `${inUse} lead(s) are in this stage, so its type cannot change. Move them first.`,
          { leads: inUse },
          409,
        );
      }
    }
    const nextActive = dto.is_active ?? cur.is_active;
    if (
      (kind !== cur.kind || nextActive !== cur.is_active) &&
      (cur.is_active || nextActive)
    ) {
      await this.assertKindsRemain(actor.institute_id, id, kind, nextActive);
    }
    const probability =
      kind === 'won'
        ? 100
        : kind === 'lost'
          ? 0
          : Math.min(99, dto.probability ?? cur.probability);
    try {
      const saved = await this.prisma.crmStage.update({
        where: { stage_id: id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          kind,
          probability,
          ...(dto.color !== undefined ? { color: clean(dto.color) } : {}),
          is_active: nextActive,
        },
      });
      await this.audit.log(actor, {
        entityType: CRM_ENTITY.STAGE,
        entityId: String(id),
        action: 'update',
        metadata: { changed: Object.keys(dto) },
      });
      return saved;
    } catch (err) {
      if (isUniqueViolation(err))
        throw new ConflictException('A stage with this name already exists');
      throw err;
    }
  }

  async reorderStages(actor: CrmPlatformUser, dto: ReorderStagesDto) {
    const all = await this.prisma.crmStage.findMany({
      where: { institute_id: actor.institute_id },
      select: { stage_id: true },
    });
    const have = new Set(all.map((s) => s.stage_id));
    const given = new Set(dto.stage_ids);
    if (
      given.size !== dto.stage_ids.length ||
      given.size !== have.size ||
      ![...given].every((i) => have.has(i))
    ) {
      throw new BusinessException(
        'INVALID_ORDER',
        'stage_ids must list every stage of the pipeline exactly once',
      );
    }
    await this.prisma.$transaction((tx) => this.renumber(tx, dto.stage_ids));
    return this.listStages(actor.institute_id);
  }

  async deleteStage(actor: CrmPlatformUser, id: number) {
    const cur = await this.findStage(actor.institute_id, id);
    const inUse = await this.prisma.crmLead.count({ where: { stage_id: id } });
    if (inUse > 0) {
      throw new BusinessException(
        'STAGE_IN_USE',
        `${inUse} lead(s) are in this stage. Move them, or deactivate the stage instead of deleting it.`,
        { leads: inUse },
        409,
      );
    }
    if (cur.is_active)
      await this.assertKindsRemain(actor.institute_id, id, cur.kind, false);
    await this.prisma.crmStage.delete({ where: { stage_id: id } });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.STAGE,
      entityId: String(id),
      action: 'delete',
      oldStatus: cur.name,
    });
    return { deleted: true };
  }

  private async findStage(instituteId: string, id: number) {
    const s = await this.prisma.crmStage.findFirst({
      where: { stage_id: id, institute_id: instituteId },
    });
    if (!s) throw new NotFoundException(`Stage #${id} not found`);
    return s;
  }

  /** The pipeline always needs an open entry stage plus a "won" and a "lost" outcome stage. */
  private async assertKindsRemain(
    instituteId: string,
    changingId: number,
    newKind: string,
    newActive: boolean,
  ) {
    const others = await this.prisma.crmStage.findMany({
      where: {
        institute_id: instituteId,
        is_active: true,
        stage_id: { not: changingId },
      },
      select: { kind: true },
    });
    const kinds = new Set(others.map((s) => s.kind as string));
    if (newActive) kinds.add(newKind);
    for (const [k, label] of [
      ['open', 'an open (working) stage'],
      ['won', 'a "won" stage'],
      ['lost', 'a "lost" stage'],
    ] as const) {
      if (!kinds.has(k)) {
        throw new BusinessException(
          'PIPELINE_INCOMPLETE',
          `The pipeline must keep at least one active ${label}`,
          { missing: k },
        );
      }
    }
  }

  private async renumber(
    tx: Pick<PrismaService, 'crmStage'>,
    order: number[],
  ): Promise<void> {
    for (let i = 0; i < order.length; i++) {
      await tx.crmStage.update({
        where: { stage_id: order[i] },
        data: { position: (i + 1) * 10 },
      });
    }
  }
}
