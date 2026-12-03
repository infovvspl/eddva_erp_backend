import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AdmissionPlatformUser } from '../../auth/admission-auth.service';
import { AdmissionAuditService } from '../../common/admission-audit.service';
import { AdmissionLookupService } from '../../common/admission-lookup.service';
import { ADM_ENTITY } from '../../common/admission-entities';
import { BusinessException } from '../../common/business-exception';
import { feeStructureApprovalEnabled, lineFingerprint } from './fee-structure-approval';
import { buildMeta, parsePagination } from '../../common/pagination.util';
import { FeeLookupService } from '../common/fee-lookup.service';
import { percentsSumTo100 } from '../common/fee-math.util';
import { parseDateOnly } from '../common/fee-dates.util';
import { pickEffectiveLines, scopeKey, type StructureLine } from '../common/fee-structure-resolver';
import {
  CreateBranchDto,
  CreateFeeCategoryDto,
  CreateInstallmentPlanDto,
  CreateStudentFeeStructureDto,
  InstallmentItemDto,
  QueryBranchDto,
  QueryFeeCategoryDto,
  QueryInstallmentPlanDto,
  QueryStudentFeeStructureDto,
  UpdateBranchDto,
  UpdateFeeCategoryDto,
  UpdateInstallmentPlanDto,
  UpdateStudentFeeStructureDto,
} from '../dto/config.dto';

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

// ── Branches ──────────────────────────────────────────────────────────────────

@Injectable()
export class BranchesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: FeeLookupService,
    private readonly audit: AdmissionAuditService,
  ) {}

  async create(actor: AdmissionPlatformUser, dto: CreateBranchDto) {
    try {
      const row = await this.prisma.admissionBranch.create({
        data: {
          institute_id: actor.institute_id,
          name: dto.name,
          code: dto.code || null,
          address: dto.address || null,
          created_by: actor.eddva_user_id,
        },
      });
      await this.audit.log(actor, { entityType: ADM_ENTITY.BRANCH, entityId: String(row.branch_id), action: 'create', metadata: { name: row.name } });
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException(`A branch named "${dto.name}" already exists.`);
      throw err;
    }
  }

  async findAll(instituteId: string, q: QueryBranchDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const where: Prisma.AdmissionBranchWhereInput = { institute_id: instituteId, is_active: q.is_active };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.admissionBranch.findMany({
        where,
        orderBy: { name: 'asc' },
        skip,
        take,
        include: { _count: { select: { programs: true } } },
      }),
      this.prisma.admissionBranch.count({ where }),
    ]);
    return { data, pagination: buildMeta(total, page, limit) };
  }

  findOne(instituteId: string, id: number) {
    return this.lookup.branch(instituteId, id);
  }

  async update(actor: AdmissionPlatformUser, id: number, dto: UpdateBranchDto) {
    await this.lookup.branch(actor.institute_id, id);
    try {
      const row = await this.prisma.admissionBranch.update({
        where: { branch_id: id },
        data: { name: dto.name, code: dto.code, address: dto.address, is_active: dto.is_active },
      });
      await this.audit.log(actor, { entityType: ADM_ENTITY.BRANCH, entityId: String(id), action: 'update', metadata: { ...dto } });
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException(`A branch named "${dto.name}" already exists.`);
      throw err;
    }
  }
}

// ── Fee categories ────────────────────────────────────────────────────────────

@Injectable()
export class FeeCategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: FeeLookupService,
    private readonly audit: AdmissionAuditService,
  ) {}

  async create(actor: AdmissionPlatformUser, dto: CreateFeeCategoryDto) {
    try {
      const row = await this.prisma.studentFeeCategory.create({
        data: {
          institute_id: actor.institute_id,
          name: dto.name,
          code: dto.code,
          type: dto.type,
          description: dto.description || null,
          created_by: actor.eddva_user_id,
        },
      });
      await this.audit.log(actor, { entityType: ADM_ENTITY.FEE_CATEGORY, entityId: String(row.category_id), action: 'create', metadata: { code: row.code, type: row.type } });
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException(`A fee category with code "${dto.code}" already exists.`);
      throw err;
    }
  }

  async findAll(instituteId: string, q: QueryFeeCategoryDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const where: Prisma.StudentFeeCategoryWhereInput = { institute_id: instituteId, type: q.type, is_active: q.is_active };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.studentFeeCategory.findMany({ where, orderBy: [{ type: 'asc' }, { name: 'asc' }], skip, take }),
      this.prisma.studentFeeCategory.count({ where }),
    ]);
    return { data, pagination: buildMeta(total, page, limit) };
  }

  findOne(instituteId: string, id: number) {
    return this.lookup.category(instituteId, id);
  }

  async update(actor: AdmissionPlatformUser, id: number, dto: UpdateFeeCategoryDto) {
    await this.lookup.category(actor.institute_id, id);
    const row = await this.prisma.studentFeeCategory.update({
      where: { category_id: id },
      data: { name: dto.name, type: dto.type, description: dto.description, is_active: dto.is_active },
    });
    await this.audit.log(actor, { entityType: ADM_ENTITY.FEE_CATEGORY, entityId: String(id), action: 'update', metadata: { ...dto } });
    return row;
  }
}

// ── Installment plans ─────────────────────────────────────────────────────────

@Injectable()
export class InstallmentPlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: FeeLookupService,
    private readonly admissionLookup: AdmissionLookupService,
    private readonly audit: AdmissionAuditService,
  ) {}

  private validateItems(items: InstallmentItemDto[]) {
    if (!percentsSumTo100(items.map((i) => i.percentage))) {
      throw new BusinessException(
        'INSTALLMENT_PERCENT_TOTAL',
        'The installment percentages must add up to exactly 100.',
        { total: items.reduce((s, i) => s + i.percentage, 0) },
      );
    }
    const labels = new Set<string>();
    for (const i of items) {
      const key = i.label.toLowerCase();
      if (labels.has(key)) throw new BusinessException('DUPLICATE_INSTALLMENT_LABEL', `Installment label "${i.label}" is used twice.`);
      labels.add(key);
    }
  }

  /** Installments are numbered by due date (ties keep the order they were sent in). */
  private numbered(items: InstallmentItemDto[]) {
    return items
      .map((i, idx) => ({ i, idx }))
      .sort((a, b) => a.i.due_date.localeCompare(b.i.due_date) || a.idx - b.idx)
      .map(({ i }, n) => ({
        installment_no: n + 1,
        label: i.label,
        percentage: new Prisma.Decimal(i.percentage),
        due_date: parseDateOnly(i.due_date),
      }));
  }

  async create(actor: AdmissionPlatformUser, dto: CreateInstallmentPlanDto) {
    await this.admissionLookup.session(actor.institute_id, dto.session_id);
    this.validateItems(dto.items);
    try {
      const plan = await this.prisma.studentFeeInstallmentPlan.create({
        data: {
          institute_id: actor.institute_id,
          session_id: dto.session_id,
          name: dto.name,
          description: dto.description || null,
          created_by: actor.eddva_user_id,
          items: { create: this.numbered(dto.items) },
        },
        include: { items: { orderBy: { installment_no: 'asc' } }, session: { select: { session_id: true, name: true } } },
      });
      await this.audit.log(actor, { entityType: ADM_ENTITY.FEE_PLAN, entityId: String(plan.plan_id), action: 'create', metadata: { name: plan.name, installments: plan.items.length } });
      return plan;
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException(`An installment plan named "${dto.name}" already exists for this academic year.`);
      throw err;
    }
  }

  async findAll(instituteId: string, q: QueryInstallmentPlanDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const where: Prisma.StudentFeeInstallmentPlanWhereInput = { institute_id: instituteId, session_id: q.session_id, is_active: q.is_active };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.studentFeeInstallmentPlan.findMany({
        where,
        orderBy: [{ session_id: 'desc' }, { name: 'asc' }],
        skip,
        take,
        include: { items: { orderBy: { installment_no: 'asc' } }, session: { select: { session_id: true, name: true } } },
      }),
      this.prisma.studentFeeInstallmentPlan.count({ where }),
    ]);
    return { data, pagination: buildMeta(total, page, limit) };
  }

  async findOne(instituteId: string, id: number) {
    await this.lookup.plan(instituteId, id);
    return this.prisma.studentFeeInstallmentPlan.findUniqueOrThrow({
      where: { plan_id: id },
      include: { items: { orderBy: { installment_no: 'asc' } }, session: { select: { session_id: true, name: true } } },
    });
  }

  async update(actor: AdmissionPlatformUser, id: number, dto: UpdateInstallmentPlanDto) {
    await this.lookup.plan(actor.institute_id, id);
    if (dto.items) this.validateItems(dto.items);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.studentFeeInstallmentPlan.update({
          where: { plan_id: id },
          data: { name: dto.name, description: dto.description, is_active: dto.is_active },
        });
        if (dto.items) {
          await tx.studentFeeInstallmentItem.deleteMany({ where: { plan_id: id } });
          await tx.studentFeeInstallmentItem.createMany({ data: this.numbered(dto.items).map((i) => ({ ...i, plan_id: id })) });
        }
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException(`An installment plan named "${dto.name}" already exists for this academic year.`);
      throw err;
    }
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_PLAN,
      entityId: String(id),
      action: 'update',
      metadata: { name: dto.name, is_active: dto.is_active, schedule_replaced: !!dto.items },
    });
    return this.findOne(actor.institute_id, id);
  }
}

// ── Fee structures ────────────────────────────────────────────────────────────

const STRUCTURE_INCLUDE = {
  category: { select: { category_id: true, name: true, code: true, type: true } },
  session: { select: { session_id: true, name: true } },
  branch: { select: { branch_id: true, name: true } },
  program: { select: { program_id: true, name: true } },
  installment_plan: { select: { plan_id: true, name: true } },
  confirmation: {
    select: {
      confirmation_id: true,
      enrollment_number: true,
      application: { select: { applicant: { select: { name: true } } } },
    },
  },
} satisfies Prisma.StudentFeeStructureInclude;

@Injectable()
export class StudentFeeStructuresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: FeeLookupService,
    private readonly admissionLookup: AdmissionLookupService,
    private readonly audit: AdmissionAuditService,
  ) {}

  async create(actor: AdmissionPlatformUser, dto: CreateStudentFeeStructureDto) {
    const inst = actor.institute_id;
    await this.admissionLookup.session(inst, dto.session_id);
    const category = await this.lookup.category(inst, dto.category_id);
    if (!category.is_active) throw new BusinessException('CATEGORY_INACTIVE', `Fee category "${category.name}" is inactive.`);

    // The target must match the scope — and only the scope's own target may be given.
    let targetId: number;
    const extra = { branch_id: dto.branch_id ?? null, program_id: dto.program_id ?? null, confirmation_id: dto.confirmation_id ?? null };
    if (dto.scope === 'branch') {
      if (!dto.branch_id || dto.program_id || dto.confirmation_id) throw new BusinessException('INVALID_SCOPE', 'A branch fee needs branch_id (and nothing else).');
      await this.lookup.branch(inst, dto.branch_id);
      targetId = dto.branch_id;
    } else if (dto.scope === 'class') {
      if (!dto.program_id || dto.branch_id || dto.confirmation_id) throw new BusinessException('INVALID_SCOPE', 'A class fee needs program_id (and nothing else).');
      await this.admissionLookup.program(inst, dto.program_id);
      targetId = dto.program_id;
    } else {
      if (!dto.confirmation_id || dto.branch_id || dto.program_id) throw new BusinessException('INVALID_SCOPE', 'A student fee needs confirmation_id (and nothing else).');
      const student = await this.lookup.student(inst, dto.confirmation_id);
      if (student.status !== 'confirmed') throw new BusinessException('ADMISSION_CANCELLED', 'This student\'s admission has been cancelled.');
      targetId = dto.confirmation_id;
    }

    let dueDate = dto.due_date ? parseDateOnly(dto.due_date) : null;
    if (dto.installment_plan_id) {
      const plan = await this.lookup.plan(inst, dto.installment_plan_id);
      if (plan.session_id !== dto.session_id) throw new BusinessException('PLAN_SESSION_MISMATCH', 'The installment plan belongs to a different academic year.');
      if (!plan.is_active) throw new BusinessException('PLAN_INACTIVE', `Installment plan "${plan.name}" is inactive.`);
      dueDate ??= plan.items[0]?.due_date ?? null;
    }
    if (!dueDate) throw new BusinessException('DUE_DATE_REQUIRED', 'due_date is required unless an installment plan is chosen.');

    try {
      const row = await this.prisma.studentFeeStructure.create({
        data: {
          institute_id: inst,
          session_id: dto.session_id,
          scope: dto.scope,
          scope_key: scopeKey(dto.scope, targetId),
          ...extra,
          category_id: dto.category_id,
          amount: new Prisma.Decimal(dto.amount),
          due_date: dueDate,
          installment_plan_id: dto.installment_plan_id ?? null,
          notes: dto.notes || null,
          created_by: actor.eddva_user_id,
        },
        include: STRUCTURE_INCLUDE,
      });
      await this.audit.log(actor, {
        entityType: ADM_ENTITY.FEE_LINE,
        entityId: String(row.structure_id),
        action: 'create',
        metadata: { scope: row.scope, scope_key: row.scope_key, category: category.code, amount: row.amount.toString() },
      });
      return row;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException(`A ${dto.scope} fee for "${category.name}" already exists for this academic year. Edit it instead.`);
      }
      throw err;
    }
  }

  async findAll(instituteId: string, q: QueryStudentFeeStructureDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const where: Prisma.StudentFeeStructureWhereInput = {
      institute_id: instituteId,
      session_id: q.session_id,
      scope: q.scope,
      branch_id: q.branch_id,
      program_id: q.program_id,
      confirmation_id: q.confirmation_id,
      category_id: q.category_id,
      is_active: q.is_active,
    };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.studentFeeStructure.findMany({
        where,
        include: STRUCTURE_INCLUDE,
        orderBy: [{ session_id: 'desc' }, { scope: 'asc' }, { category_id: 'asc' }],
        skip,
        take,
      }),
      this.prisma.studentFeeStructure.count({ where }),
    ]);
    return { data, pagination: buildMeta(total, page, limit) };
  }

  async findOne(instituteId: string, id: number) {
    const row = await this.prisma.studentFeeStructure.findFirst({
      where: { structure_id: id, institute_id: instituteId },
      include: STRUCTURE_INCLUDE,
    });
    if (!row) throw new NotFoundException(`Fee structure #${id} not found`);
    return row;
  }

  async update(actor: AdmissionPlatformUser, id: number, dto: UpdateStudentFeeStructureDto) {
    const existing = await this.findOne(actor.institute_id, id);
    let planId: number | null | undefined = undefined;
    let dueDate = dto.due_date ? parseDateOnly(dto.due_date) : undefined;
    if (dto.installment_plan_id !== undefined) {
      if (dto.installment_plan_id === null) {
        planId = null;
      } else {
        const plan = await this.lookup.plan(actor.institute_id, dto.installment_plan_id);
        if (plan.session_id !== existing.session_id) throw new BusinessException('PLAN_SESSION_MISMATCH', 'The installment plan belongs to a different academic year.');
        if (!plan.is_active) throw new BusinessException('PLAN_INACTIVE', `Installment plan "${plan.name}" is inactive.`);
        planId = plan.plan_id;
        dueDate ??= plan.items[0]?.due_date;
      }
    }
    const row = await this.prisma.studentFeeStructure.update({
      where: { structure_id: id },
      data: {
        amount: dto.amount !== undefined ? new Prisma.Decimal(dto.amount) : undefined,
        due_date: dueDate,
        installment_plan_id: planId,
        notes: dto.notes,
        is_active: dto.is_active,
      },
      include: STRUCTURE_INCLUDE,
    });
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_LINE,
      entityId: String(id),
      action: 'update',
      metadata: { amount: { from: existing.amount.toString(), to: row.amount.toString() }, is_active: row.is_active },
    });
    return row;
  }

  /** A line that has already produced charges is kept (deactivate it instead) so the ledger always explains where a charge came from. */
  async remove(actor: AdmissionPlatformUser, id: number) {
    await this.findOne(actor.institute_id, id);
    const used = await this.prisma.studentFeeCharge.count({ where: { structure_id: id } });
    if (used > 0) {
      throw new BusinessException('STRUCTURE_IN_USE', `This fee line has produced ${used} charge(s) and cannot be deleted. Deactivate it instead.`, { charges: used });
    }
    await this.prisma.studentFeeStructure.delete({ where: { structure_id: id } });
    await this.audit.log(actor, { entityType: ADM_ENTITY.FEE_LINE, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }

  /** ERP_FEE_STRUCTURE_APPROVAL: refuses while an active line of the year is not approved as it stands. */
  async assertApproved(instituteId: string, sessionId: number): Promise<void> {
    if (!feeStructureApprovalEnabled()) return;
    const lines = await this.prisma.studentFeeStructure.findMany({
      where: { institute_id: instituteId, session_id: sessionId, is_active: true, category: { is_active: true } },
      include: { installment_plan: { select: { items: { select: { installment_no: true, percentage: true, due_date: true } } } } },
    });
    const approvals = await this.prisma.studentFeeStructureApproval.findMany({
      where: { institute_id: instituteId, structure_id: { in: lines.map((l) => l.structure_id) } },
    });
    const approved = new Map(approvals.map((a) => [a.structure_id, a.fingerprint]));
    const waiting = lines.filter((l) => approved.get(l.structure_id) !== lineFingerprint(l)).map((l) => l.structure_id);
    if (waiting.length) {
      throw new BusinessException('FEE_STRUCTURE_NOT_APPROVED', `${waiting.length} fee line(s) of this academic year await approval. Fees cannot be generated until they are approved.`, { structure_ids: waiting });
    }
  }

  /** Active lines of a year, in the shape the resolver takes. */
  async activeLines(instituteId: string, sessionId: number, tx?: Prisma.TransactionClient): Promise<StructureLine[]> {
    const rows = await (tx ?? this.prisma).studentFeeStructure.findMany({
      where: { institute_id: instituteId, session_id: sessionId, is_active: true, category: { is_active: true } },
    });
    return rows.map((r) => ({
      structure_id: r.structure_id,
      scope: r.scope,
      category_id: r.category_id,
      amount: r.amount,
      due_date: r.due_date,
      installment_plan_id: r.installment_plan_id,
      branch_id: r.branch_id,
      program_id: r.program_id,
      confirmation_id: r.confirmation_id,
    }));
  }

  /** What this student would be billed for in a year, and which line each category comes from. */
  async preview(instituteId: string, confirmationId: number, sessionId: number) {
    const student = await this.lookup.student(instituteId, confirmationId);
    await this.admissionLookup.session(instituteId, sessionId);
    const lines = await this.activeLines(instituteId, sessionId);
    const picked = pickEffectiveLines(lines, {
      confirmation_id: confirmationId,
      program_id: student.application.program_id,
      branch_id: student.application.program.campus_id,
    });
    const ids = picked.map((p) => p.structure_id);
    const rows = await this.prisma.studentFeeStructure.findMany({ where: { structure_id: { in: ids } }, include: STRUCTURE_INCLUDE, orderBy: { category_id: 'asc' } });
    return {
      confirmation_id: confirmationId,
      session_id: sessionId,
      total: rows.reduce((s, r) => s.add(r.amount), new Prisma.Decimal(0)).toString(),
      lines: rows,
    };
  }
}
