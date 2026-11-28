import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AdmissionPlatformUser } from '../../auth/admission-auth.service';
import { isAdmissionAdmin } from '../../common/admission-access.service';
import { AdmissionAuditService } from '../../common/admission-audit.service';
import { AdmissionLookupService } from '../../common/admission-lookup.service';
import { ADM_ENTITY } from '../../common/admission-entities';
import { BusinessException } from '../../common/business-exception';
import { buildMeta, parsePagination } from '../../common/pagination.util';
import { FeeEngineService } from '../common/fee-engine.service';
import { FeeLookupService } from '../common/fee-lookup.service';
import { rupees, toPaise } from '../common/fee-math.util';
import { FeeLedgerService } from '../ledger/fee-ledger.service';
import { CreateConcessionDto, DecisionDto, QueryConcessionDto } from '../dto/ledger.dto';

const INCLUDE = {
  category: { select: { category_id: true, name: true } },
  session: { select: { session_id: true, name: true } },
  confirmation: {
    select: {
      confirmation_id: true,
      enrollment_number: true,
      application: { select: { applicant: { select: { name: true } }, program: { select: { name: true } } } },
    },
  },
} satisfies Prisma.StudentFeeConcessionInclude;

@Injectable()
export class FeeConcessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: FeeLookupService,
    private readonly admissionLookup: AdmissionLookupService,
    private readonly engine: FeeEngineService,
    private readonly ledger: FeeLedgerService,
    private readonly audit: AdmissionAuditService,
  ) {}

  /** A concession or scholarship starts as a request; nothing changes in the ledger until someone approves it. */
  async request(actor: AdmissionPlatformUser, dto: CreateConcessionDto) {
    const inst = actor.institute_id;
    const student = await this.lookup.student(inst, dto.confirmation_id);
    if (student.status !== 'confirmed') throw new BusinessException('ADMISSION_CANCELLED', 'This student\'s admission has been cancelled.');
    await this.admissionLookup.session(inst, dto.session_id);
    if (dto.category_id) await this.lookup.category(inst, dto.category_id);
    if (dto.mode === 'percent' && dto.value > 100) throw new BusinessException('INVALID_VALUE', 'A percentage cannot exceed 100.');

    const row = await this.prisma.studentFeeConcession.create({
      data: {
        institute_id: inst,
        confirmation_id: dto.confirmation_id,
        session_id: dto.session_id,
        kind: dto.kind,
        name: dto.name,
        category_id: dto.category_id ?? null,
        mode: dto.mode,
        value: new Prisma.Decimal(dto.value),
        reason: dto.reason || null,
        requested_by: actor.eddva_user_id,
      },
      include: INCLUDE,
    });
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_CONCESSION,
      entityId: String(row.concession_id),
      action: 'request',
      newStatus: 'pending',
      metadata: { confirmation_id: row.confirmation_id, kind: row.kind, mode: row.mode, value: row.value.toString() },
    });
    return row;
  }

  async findAll(instituteId: string, q: QueryConcessionDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const where: Prisma.StudentFeeConcessionWhereInput = {
      institute_id: instituteId,
      confirmation_id: q.confirmation_id,
      session_id: q.session_id,
      kind: q.kind,
      status: q.status,
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.studentFeeConcession.findMany({ where, include: INCLUDE, orderBy: { concession_id: 'desc' }, skip, take }),
      this.prisma.studentFeeConcession.count({ where }),
    ]);
    const applied = await this.prisma.studentFeeAdjustment.groupBy({
      by: ['concession_id'],
      where: { concession_id: { in: rows.map((r) => r.concession_id) }, voided_at: null },
      _sum: { amount: true },
    });
    const appliedBy = new Map(applied.map((a) => [a.concession_id, rupees(-toPaise(a._sum.amount))]));
    return {
      data: rows.map((r) => ({ ...r, applied_amount: appliedBy.get(r.concession_id) ?? '0.00' })),
      pagination: buildMeta(total, page, limit),
    };
  }

  async findOne(instituteId: string, id: number) {
    const row = await this.prisma.studentFeeConcession.findFirst({ where: { concession_id: id, institute_id: instituteId }, include: INCLUDE });
    if (!row) throw new NotFoundException(`Concession #${id} not found`);
    const applied = await this.prisma.studentFeeAdjustment.aggregate({ where: { concession_id: id, voided_at: null }, _sum: { amount: true } });
    return { ...row, applied_amount: rupees(-toPaise(applied._sum.amount)) };
  }

  private assertCanDecide(actor: AdmissionPlatformUser, requestedBy: string | null) {
    // Maker-checker: whoever asked cannot also approve, unless they are an institute admin.
    if (requestedBy && requestedBy === actor.eddva_user_id && !isAdmissionAdmin(actor)) {
      throw new BusinessException('SELF_APPROVAL_NOT_ALLOWED', 'You cannot approve a request you raised yourself.');
    }
  }

  async approve(actor: AdmissionPlatformUser, id: number, dto: DecisionDto) {
    const inst = actor.institute_id;
    const con = await this.findOne(inst, id);
    this.assertCanDecide(actor, con.requested_by);

    await this.prisma.$transaction(async (tx) => {
      await this.lookup.lockStudent(inst, con.confirmation_id, tx);
      const result = await tx.studentFeeConcession.updateMany({
        where: { concession_id: id, status: 'pending' },
        data: { status: 'approved', decided_by: actor.eddva_user_id, decided_at: new Date(), decision_note: dto.note || null },
      });
      if (result.count === 0) throw new BusinessException('CONCESSION_NOT_PENDING', `This request is already ${con.status}.`);
      await this.engine.reconcileConcessions(tx, inst, con.confirmation_id, con.session_id);
    });

    const done = await this.findOne(inst, id);
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_CONCESSION,
      entityId: String(id),
      action: 'approve',
      oldStatus: 'pending',
      newStatus: 'approved',
      metadata: { confirmation_id: con.confirmation_id, applied_amount: done.applied_amount },
    });
    const student = await this.lookup.student(inst, con.confirmation_id);
    await this.ledger.notifyStudent(
      student,
      id,
      'fee_concession_approved',
      `${done.kind === 'scholarship' ? 'Scholarship' : 'Concession'} "${done.name}" has been approved for ${student.application.applicant.name}: ₹${done.applied_amount} off the fees.`,
      ADM_ENTITY.FEE_CONCESSION,
    );
    return done;
  }

  async reject(actor: AdmissionPlatformUser, id: number, dto: DecisionDto) {
    const inst = actor.institute_id;
    const con = await this.findOne(inst, id);
    this.assertCanDecide(actor, con.requested_by);
    if (!dto.note?.trim()) throw new BusinessException('NOTE_REQUIRED', 'Say why the request is being rejected.');
    const result = await this.prisma.studentFeeConcession.updateMany({
      where: { concession_id: id, status: 'pending' },
      data: { status: 'rejected', decided_by: actor.eddva_user_id, decided_at: new Date(), decision_note: dto.note.trim() },
    });
    if (result.count === 0) throw new BusinessException('CONCESSION_NOT_PENDING', `This request is already ${con.status}.`);
    await this.audit.log(actor, { entityType: ADM_ENTITY.FEE_CONCESSION, entityId: String(id), action: 'reject', oldStatus: 'pending', newStatus: 'rejected', reason: dto.note.trim() });
    return this.findOne(inst, id);
  }

  /** Takes back an approved concession: its discounts disappear and the student owes the full amount again. */
  async revoke(actor: AdmissionPlatformUser, id: number, dto: DecisionDto) {
    const inst = actor.institute_id;
    const con = await this.findOne(inst, id);
    if (!dto.note?.trim()) throw new BusinessException('NOTE_REQUIRED', 'Say why this is being revoked.');
    await this.prisma.$transaction(async (tx) => {
      await this.lookup.lockStudent(inst, con.confirmation_id, tx);
      const result = await tx.studentFeeConcession.updateMany({
        where: { concession_id: id, status: 'approved' },
        data: { status: 'revoked', decided_by: actor.eddva_user_id, decided_at: new Date(), decision_note: dto.note!.trim() },
      });
      if (result.count === 0) throw new BusinessException('CONCESSION_NOT_APPROVED', 'Only an approved concession can be revoked.');
      await tx.studentFeeAdjustment.updateMany({
        where: { concession_id: id, voided_at: null },
        data: { voided_at: new Date(), voided_by: actor.eddva_user_id },
      });
      // Freed room may let a later concession reach charges it could not before.
      await this.engine.reconcileConcessions(tx, inst, con.confirmation_id, con.session_id);
    });
    await this.audit.log(actor, { entityType: ADM_ENTITY.FEE_CONCESSION, entityId: String(id), action: 'revoke', oldStatus: 'approved', newStatus: 'revoked', reason: dto.note.trim() });
    return this.findOne(inst, id);
  }
}
