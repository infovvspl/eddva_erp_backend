import { randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AdmissionPlatformUser } from '../../auth/admission-auth.service';
import { AdmissionAuditService } from '../../common/admission-audit.service';
import { AdmissionLookupService } from '../../common/admission-lookup.service';
import { ADM_ENTITY } from '../../common/admission-entities';
import { BusinessException } from '../../common/business-exception';
import { buildMeta, parsePagination } from '../../common/pagination.util';
import { AdmissionNotificationService } from '../../notifications/admission-notification.service';
import { FeeEngineService, type ChargeBalance } from '../common/fee-engine.service';
import { chargeBalanceCte, num } from '../common/fee-balance.sql';
import { feeToday, parseDateOnly } from '../common/fee-dates.util';
import { chargeState, rupees, toPaise } from '../common/fee-math.util';
import { FeeLookupService, type FeeStudent } from '../common/fee-lookup.service';
import { expandLine, pickEffectiveLines } from '../common/fee-structure-resolver';
import { feeRecipients } from '../common/fee-recipients.util';
import { StudentFeeStructuresService } from '../config/fee-config.services';
import { feeStructureApprovalEnabled } from '../config/fee-structure-approval';
import {
  AdjustChargeDto,
  CancelChargeDto,
  CreateChargeDto,
  GenerateFeesDto,
  QueryFeeStudentsDto,
  WaiveLateFeeDto,
} from '../dto/ledger.dto';

export interface FeeStudentRow {
  confirmation_id: number;
  enrollment_number: string;
  student_name: string;
  guardian_name: string | null;
  guardian_contact: string | null;
  program_id: number;
  program_name: string;
  branch_id: number | null;
  branch_name: string | null;
  charge_count: number;
  payable: number;
  paid: number;
  due: number;
  overdue: number;
}

@Injectable()
export class FeeLedgerService {
  private readonly logger = new Logger(FeeLedgerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: FeeLookupService,
    private readonly admissionLookup: AdmissionLookupService,
    private readonly engine: FeeEngineService,
    private readonly structures: StudentFeeStructuresService,
    private readonly audit: AdmissionAuditService,
    private readonly notifications: AdmissionNotificationService,
  ) {}

  // ── Roster ─────────────────────────────────────────────────────────────────

  /** Enrolled students with their fee totals (payable / paid / due / overdue). */
  async listStudents(instituteId: string, q: QueryFeeStudentsDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const today = feeToday();
    const search = q.search?.trim();
    const sessionJoin = q.session_id ? Prisma.sql`AND cb.session_id = ${q.session_id}` : Prisma.empty;
    const filters = [
      q.program_id ? Prisma.sql`AND app.program_id = ${q.program_id}` : Prisma.empty,
      q.branch_id ? Prisma.sql`AND prog.branch_id = ${q.branch_id}` : Prisma.empty,
      search
        ? Prisma.sql`AND (ap.name ILIKE ${'%' + search + '%'} OR conf.enrollment_number ILIKE ${'%' + search + '%'}
            OR app.application_number ILIKE ${'%' + search + '%'} OR ap.guardian_contact ILIKE ${'%' + search + '%'})`
        : Prisma.empty,
    ];
    const overdueExpr = Prisma.sql`COALESCE(SUM(CASE WHEN cb.due > 0 AND cb.due_date < ${today}::date THEN cb.due ELSE 0 END), 0)`;
    const having =
      q.status === 'due'
        ? Prisma.sql`HAVING COALESCE(SUM(cb.due), 0) > 0`
        : q.status === 'overdue'
          ? Prisma.sql`HAVING ${overdueExpr} > 0`
          : q.status === 'paid'
            ? Prisma.sql`HAVING COUNT(cb.charge_id) > 0 AND COALESCE(SUM(cb.due), 0) <= 0`
            : q.status === 'no_fees'
              ? Prisma.sql`HAVING COUNT(cb.charge_id) = 0`
              : Prisma.empty;

    const base = Prisma.sql`
      SELECT conf.confirmation_id, conf.enrollment_number, ap.name AS student_name,
             ap.guardian_name, ap.guardian_contact,
             prog.program_id, prog.name AS program_name, br.branch_id, br.name AS branch_name,
             COUNT(cb.charge_id)::int AS charge_count,
             COALESCE(SUM(cb.payable), 0)::float8 AS payable,
             COALESCE(SUM(cb.paid), 0)::float8 AS paid,
             COALESCE(SUM(cb.due), 0)::float8 AS due,
             ${overdueExpr}::float8 AS overdue
      FROM admission_confirmations conf
      JOIN admission_applications app ON app.application_id = conf.application_id
      JOIN admission_applicants ap ON ap.applicant_id = app.applicant_id
      JOIN admission_programs prog ON prog.program_id = app.program_id
      LEFT JOIN admission_branches br ON br.branch_id = prog.branch_id
      LEFT JOIN cb ON cb.confirmation_id = conf.confirmation_id ${sessionJoin}
      WHERE app.institute_id = ${instituteId} AND app.deleted_at IS NULL AND conf.status = 'confirmed'
      ${Prisma.join(filters, ' ')}
      GROUP BY conf.confirmation_id, ap.applicant_id, prog.program_id, br.branch_id
      ${having}`;

    const [rows, count] = await Promise.all([
      this.prisma.$queryRaw<FeeStudentRow[]>(Prisma.sql`
        WITH ${chargeBalanceCte(instituteId)}
        ${base} ORDER BY ap.name ASC, conf.confirmation_id ASC LIMIT ${take} OFFSET ${skip}`),
      this.prisma.$queryRaw<Array<{ n: number }>>(Prisma.sql`
        WITH ${chargeBalanceCte(instituteId)}
        SELECT COUNT(*)::int AS n FROM (${base}) t`),
    ]);
    return { data: rows, pagination: buildMeta(count[0]?.n ?? 0, page, limit) };
  }

  // ── One student's ledger ───────────────────────────────────────────────────

  async getLedger(instituteId: string, confirmationId: number, sessionId?: number) {
    const student = await this.lookup.student(instituteId, confirmationId);
    const today = feeToday();

    const [charges, payments, refunds, concessions] = await Promise.all([
      this.prisma.studentFeeCharge.findMany({
        where: { confirmation_id: confirmationId, session_id: sessionId },
        include: {
          category: { select: { category_id: true, name: true, code: true, type: true } },
          session: { select: { session_id: true, name: true } },
          adjustments: { orderBy: { created_at: 'asc' } },
          allocations: { select: { allocation_id: true, amount: true, payment_id: true, refund_id: true } },
        },
        orderBy: [{ due_date: 'asc' }, { installment_no: 'asc' }, { charge_id: 'asc' }],
      }),
      this.prisma.studentFeePayment.findMany({
        where: { confirmation_id: confirmationId },
        include: { allocations: { select: { charge_id: true, amount: true } } },
        orderBy: [{ payment_date: 'desc' }, { payment_id: 'desc' }],
      }),
      this.prisma.studentFeeRefund.findMany({
        where: { confirmation_id: confirmationId },
        orderBy: { requested_at: 'desc' },
      }),
      this.prisma.studentFeeConcession.findMany({
        where: { confirmation_id: confirmationId, session_id: sessionId },
        include: { category: { select: { category_id: true, name: true } }, session: { select: { session_id: true, name: true } } },
        orderBy: { concession_id: 'desc' },
      }),
    ]);

    const summary = { payable: 0, paid: 0, due: 0, overdue: 0, discounts: 0, late_fees: 0, charges: 0 };
    const rows = charges.map((c) => {
      let manual = 0;
      let discounts = 0;
      let late = 0;
      for (const a of c.adjustments) {
        if (a.voided_at) continue;
        const v = toPaise(a.amount);
        if (a.type === 'late_fee') late += v;
        else if (a.type === 'concession' || a.type === 'scholarship') discounts += -v;
        else manual += v;
      }
      const amount = toPaise(c.amount);
      const payable = amount + manual - discounts + late;
      const paid = c.allocations.reduce((s, a) => s + toPaise(a.amount), 0);
      const state = chargeState({ cancelled: c.status === 'cancelled', payable, paid, dueDate: c.due_date, today });
      if (c.status === 'open') {
        summary.payable += payable;
        summary.paid += paid;
        summary.due += payable - paid;
        summary.discounts += discounts;
        summary.late_fees += late;
        summary.charges++;
        if (state === 'overdue') summary.overdue += payable - paid;
      }
      const { allocations: _allocations, ...rest } = c;
      void _allocations;
      return {
        ...rest,
        amount: rupees(amount),
        payable: rupees(payable),
        paid: rupees(paid),
        due: rupees(Math.max(0, payable - paid)),
        discounts: rupees(discounts),
        late_fee: rupees(late),
        state,
        days_overdue: state === 'overdue' ? Math.round((today.getTime() - c.due_date.getTime()) / 86400000) : 0,
      };
    });

    const refunded = refunds.filter((r) => r.status === 'processed').reduce((s, r) => s + toPaise(r.amount), 0);
    const unallocated = payments.reduce((s, p) => s + toPaise(p.unallocated_amount), 0);
    return {
      student: this.presentStudent(student),
      summary: {
        payable: rupees(summary.payable),
        paid: rupees(summary.paid),
        due: rupees(summary.due),
        overdue: rupees(summary.overdue),
        discounts: rupees(summary.discounts),
        late_fees: rupees(summary.late_fees),
        refunded: rupees(refunded),
        unallocated_credit: rupees(unallocated),
        charge_count: summary.charges,
      },
      charges: rows,
      payments,
      refunds,
      concessions,
    };
  }

  presentStudent(s: FeeStudent) {
    const a = s.application;
    return {
      confirmation_id: s.confirmation_id,
      enrollment_number: s.enrollment_number,
      admission_status: s.status,
      name: a.applicant.name,
      guardian_name: a.applicant.guardian_name,
      guardian_contact: a.applicant.guardian_contact,
      email: a.applicant.email,
      phone: a.applicant.phone,
      application_number: a.application_number,
      program: { program_id: a.program.program_id, name: a.program.name, level: a.program.level },
      branch: a.program.campus,
      intake_session: a.session,
    };
  }

  // ── Generate fees ──────────────────────────────────────────────────────────

  /**
   * Raises each enrolled student's charges for an academic year from the fee
   * structures (student line > class line > branch line, per category). Safe to
   * run again: a charge that already exists is never duplicated or changed, so
   * a re-run only adds what is new (a new category, a late-enrolled student).
   */
  async generate(actor: AdmissionPlatformUser, dto: GenerateFeesDto) {
    const inst = actor.institute_id;
    await this.admissionLookup.session(inst, dto.session_id);
    const intakeSession = dto.from_session_id ?? dto.session_id;
    if (dto.from_session_id) await this.admissionLookup.session(inst, dto.from_session_id);

    if (feeStructureApprovalEnabled()) await this.structures.assertApproved(inst, dto.session_id);
    const lines = await this.structures.activeLines(inst, dto.session_id);
    if (lines.length === 0) {
      throw new BusinessException('NO_FEE_STRUCTURE', 'No active fee structure is configured for this academic year yet.', { session_id: dto.session_id });
    }
    const categories = new Map((await this.prisma.studentFeeCategory.findMany({ where: { institute_id: inst } })).map((c) => [c.category_id, c.name]));
    const plans = new Map(
      (
        await this.prisma.studentFeeInstallmentPlan.findMany({
          where: { institute_id: inst, session_id: dto.session_id },
          include: { items: true },
        })
      ).map((p) => [p.plan_id, p.items]),
    );

    const targets = await this.prisma.admissionConfirmation.findMany({
      where: {
        status: 'confirmed',
        confirmation_id: dto.confirmation_ids?.length ? { in: dto.confirmation_ids } : undefined,
        application: {
          institute_id: inst,
          deleted_at: null,
          session_id: intakeSession,
          program_id: dto.program_id,
          program: dto.branch_id ? { campus_id: dto.branch_id } : undefined,
        },
      },
      select: { confirmation_id: true, application: { select: { program_id: true, program: { select: { campus_id: true } } } } },
      orderBy: { confirmation_id: 'asc' },
    });

    const result = { students: targets.length, students_billed: 0, students_without_structure: 0, charges_created: 0, charges_existing: 0, total_amount: 0, dry_run: !!dto.dry_run };
    const today = feeToday();

    for (const t of targets) {
      const effective = pickEffectiveLines(lines, {
        confirmation_id: t.confirmation_id,
        program_id: t.application.program_id,
        branch_id: t.application.program.campus_id,
      });
      const planned = effective.flatMap((l) =>
        expandLine(
          l,
          categories.get(l.category_id) ?? 'Fee',
          l.installment_plan_id ? (plans.get(l.installment_plan_id) ?? null) : null,
        ).map((p) => ({ ...p, structure_id: l.structure_id, category_id: l.category_id })),
      );
      if (planned.length === 0) {
        result.students_without_structure++;
        continue;
      }

      const existing = await this.prisma.studentFeeCharge.findMany({
        where: { confirmation_id: t.confirmation_id, session_id: dto.session_id, source_key: { in: planned.map((p) => p.source_key) } },
        select: { source_key: true },
      });
      const have = new Set(existing.map((e) => e.source_key));
      const fresh = planned.filter((p) => !have.has(p.source_key));
      result.charges_existing += planned.length - fresh.length;
      result.total_amount += fresh.reduce((s, p) => s + p.amount, 0);
      if (fresh.length > 0) result.students_billed++;
      if (dto.dry_run || fresh.length === 0) {
        result.charges_created += fresh.length;
        continue;
      }

      const created = await this.prisma.$transaction(async (tx) => {
        await this.lookup.lockStudent(inst, t.confirmation_id, tx);
        const r = await tx.studentFeeCharge.createMany({
          data: fresh.map((p) => ({
            institute_id: inst,
            confirmation_id: t.confirmation_id,
            session_id: dto.session_id,
            category_id: p.category_id,
            structure_id: p.structure_id,
            source_key: p.source_key,
            installment_no: p.installment_no,
            label: p.label,
            amount: new Prisma.Decimal(rupees(p.amount)),
            due_date: p.due_date,
            created_by: actor.eddva_user_id,
          })),
          skipDuplicates: true,
        });
        await this.engine.reconcileConcessions(tx, inst, t.confirmation_id, dto.session_id);
        await this.engine.refreshLateFees(tx, inst, t.confirmation_id, today, actor.eddva_user_id);
        return r.count;
      });
      result.charges_created += created;
    }
    // Money was already counted in `fresh`; with skipDuplicates the created count is the truth.
    result.total_amount = Math.round(result.total_amount) / 100;

    if (!dto.dry_run) {
      await this.audit.log(actor, {
        entityType: ADM_ENTITY.FEE_CHARGE,
        entityId: `generate:${dto.session_id}`,
        action: 'generate',
        metadata: { ...result, session_id: dto.session_id, from_session_id: intakeSession, program_id: dto.program_id, branch_id: dto.branch_id },
      });
    }
    return result;
  }

  /**
   * Called right after an admission is confirmed: raises that student's fees for their intake year if a fee
   * structure exists. Silent when there is none (fees can be generated later) and never throws.
   */
  async autoGenerateForNewStudent(actor: AdmissionPlatformUser, confirmationId: number, sessionId: number): Promise<void> {
    try {
      await this.generate(actor, { session_id: sessionId, confirmation_ids: [confirmationId] });
    } catch (err) {
      if (err instanceof BusinessException) return; // e.g. no fee structure configured yet
      this.logger.warn(`Auto fee generation failed for student #${confirmationId}: ${(err as Error).message}`);
    }
  }

  // ── One-off charge, cancel, adjust, waive ─────────────────────────────────

  async createCharge(actor: AdmissionPlatformUser, dto: CreateChargeDto) {
    const inst = actor.institute_id;
    await this.admissionLookup.session(inst, dto.session_id);
    const category = await this.lookup.category(inst, dto.category_id);
    const due = parseDateOnly(dto.due_date);

    const charge = await this.prisma.$transaction(async (tx) => {
      const student = await this.lookup.lockStudent(inst, dto.confirmation_id, tx);
      if (student.status !== 'confirmed') throw new BusinessException('ADMISSION_CANCELLED', 'This student\'s admission has been cancelled.');
      const row = await tx.studentFeeCharge.create({
        data: {
          institute_id: inst,
          confirmation_id: dto.confirmation_id,
          session_id: dto.session_id,
          category_id: dto.category_id,
          source_key: `adhoc:${randomUUID()}`,
          label: dto.label || category.name,
          amount: new Prisma.Decimal(dto.amount),
          due_date: due,
          created_by: actor.eddva_user_id,
        },
      });
      await this.engine.reconcileConcessions(tx, inst, dto.confirmation_id, dto.session_id);
      await this.engine.refreshLateFees(tx, inst, dto.confirmation_id, feeToday(), actor.eddva_user_id);
      return row;
    });

    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_CHARGE,
      entityId: String(charge.charge_id),
      action: 'create',
      metadata: { confirmation_id: dto.confirmation_id, amount: charge.amount.toString(), label: charge.label },
    });
    const student = await this.lookup.student(inst, dto.confirmation_id);
    await this.notifyStudent(student, charge.charge_id, 'fee_charge_raised', `A fee of ${charge.amount.toString()} (${charge.label}) has been raised for ${student.application.applicant.name}, due ${dto.due_date}.`);
    return charge;
  }

  async cancelCharge(actor: AdmissionPlatformUser, chargeId: number, dto: CancelChargeDto) {
    const inst = actor.institute_id;
    const charge = await this.lookup.charge(inst, chargeId);
    await this.prisma.$transaction(async (tx) => {
      await this.lookup.lockStudent(inst, charge.confirmation_id, tx);
      const [fresh] = await tx.studentFeeCharge.findMany({ where: { charge_id: chargeId } });
      if (fresh.status === 'cancelled') throw new BusinessException('CHARGE_ALREADY_CANCELLED', 'This charge is already cancelled.');
      const paid = await tx.studentFeeAllocation.aggregate({ where: { charge_id: chargeId }, _sum: { amount: true } });
      if (toPaise(paid._sum.amount) !== 0) {
        throw new BusinessException('CHARGE_HAS_PAYMENTS', 'This charge has payments against it. Refund them first, or adjust the amount instead of cancelling.');
      }
      await tx.studentFeeCharge.update({ where: { charge_id: chargeId }, data: { status: 'cancelled' } });
      await this.engine.reconcileConcessions(tx, inst, charge.confirmation_id, charge.session_id);
    });
    await this.audit.log(actor, { entityType: ADM_ENTITY.FEE_CHARGE, entityId: String(chargeId), action: 'cancel', reason: dto.reason, metadata: { confirmation_id: charge.confirmation_id } });
    return this.lookup.charge(inst, chargeId);
  }

  async adjust(actor: AdmissionPlatformUser, dto: AdjustChargeDto) {
    const inst = actor.institute_id;
    const charge = await this.lookup.charge(inst, dto.charge_id);
    const adjustment = await this.prisma.$transaction(async (tx) => {
      await this.lookup.lockStudent(inst, charge.confirmation_id, tx);
      const [b] = await this.engine.balances(tx, charge.confirmation_id, { chargeIds: [charge.charge_id] });
      if (!b) throw new BusinessException('CHARGE_NOT_OPEN', 'This charge is cancelled and cannot be adjusted.');
      const delta = toPaise(dto.amount) * (dto.direction === 'credit' ? -1 : 1);
      if (b.payable + delta < b.paid) {
        throw new BusinessException(
          'ADJUSTMENT_BELOW_PAID',
          'A credit cannot take the charge below what has already been paid. Refund the payment instead.',
          { paid: rupees(b.paid), payable_after: rupees(b.payable + delta) },
        );
      }
      return tx.studentFeeAdjustment.create({
        data: {
          institute_id: inst,
          confirmation_id: charge.confirmation_id,
          charge_id: charge.charge_id,
          type: 'adjustment',
          amount: new Prisma.Decimal(rupees(delta)),
          reason: dto.reason,
          created_by: actor.eddva_user_id,
        },
      });
    });
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_ADJUSTMENT,
      entityId: String(adjustment.adjustment_id),
      action: dto.direction,
      reason: dto.reason,
      metadata: { charge_id: charge.charge_id, confirmation_id: charge.confirmation_id, amount: adjustment.amount.toString() },
    });
    return adjustment;
  }

  async waiveLateFee(actor: AdmissionPlatformUser, chargeId: number, dto: WaiveLateFeeDto) {
    const inst = actor.institute_id;
    const charge = await this.lookup.charge(inst, chargeId);
    const voided = await this.prisma.$transaction(async (tx) => {
      await this.lookup.lockStudent(inst, charge.confirmation_id, tx);
      const live = await tx.studentFeeAdjustment.findFirst({ where: { charge_id: chargeId, type: 'late_fee', voided_at: null } });
      const [b] = await this.engine.balances(tx, charge.confirmation_id, { chargeIds: [chargeId] });
      if (b && live && b.payable - toPaise(live.amount) < b.paid) {
        throw new BusinessException(
          'LATE_FEE_ALREADY_PAID',
          'Part of this late fee has already been paid, so it cannot be waived. Refund the amount instead.',
          { paid: rupees(b.paid), payable_without_late_fee: rupees(b.payable - toPaise(live.amount)) },
        );
      }
      await tx.studentFeeCharge.update({ where: { charge_id: chargeId }, data: { late_fee_waived: true } });
      if (!live) return null;
      return tx.studentFeeAdjustment.update({ where: { adjustment_id: live.adjustment_id }, data: { voided_at: new Date(), voided_by: actor.eddva_user_id, reason: `${live.reason ?? 'Late fee'} — waived: ${dto.reason}` } });
    });
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_CHARGE,
      entityId: String(chargeId),
      action: 'waive_late_fee',
      reason: dto.reason,
      metadata: { confirmation_id: charge.confirmation_id, waived_amount: voided?.amount.toString() ?? '0' },
    });
    return { charge_id: chargeId, waived: voided ? voided.amount.toString() : '0' };
  }

  /** Balances of a student, for callers that need them outside a transaction. */
  async balancesFor(confirmationId: number): Promise<ChargeBalance[]> {
    return this.engine.balances(this.prisma, confirmationId);
  }

  // ── Scheduler entry points ─────────────────────────────────────────────────

  /** Daily sweep: accrues late fees for every student with an overdue unpaid charge. */
  async runLateFeeSweep(asOf: Date = feeToday()): Promise<{ students: number; charges: number }> {
    const rows = await this.prisma.$queryRaw<Array<{ institute_id: string; confirmation_id: number }>>(Prisma.sql`
      SELECT DISTINCT c.institute_id, c.confirmation_id
      FROM student_fee_charges c
      JOIN student_fee_settings s ON s.institute_id = c.institute_id AND s.late_fee_enabled = true
      WHERE c.status = 'open' AND c.late_fee_waived = false AND c.due_date < ${asOf}::date
    `);
    let charges = 0;
    for (const r of rows) {
      try {
        charges += await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT confirmation_id FROM admission_confirmations WHERE confirmation_id = ${r.confirmation_id} FOR UPDATE`;
          return this.engine.refreshLateFees(tx, r.institute_id, r.confirmation_id, asOf, 'system');
        });
      } catch {
        // one student's failure must not stop the sweep; the next run retries it
      }
    }
    return { students: rows.length, charges };
  }

  // ── Notifications ──────────────────────────────────────────────────────────

  async notifyStudent(student: FeeStudent, entityId: number, eventType: string, message: string, entityType: string = ADM_ENTITY.FEE_CHARGE) {
    await this.notifications.queueMany(
      feeRecipients(student.application.applicant).map((r) => ({
        instituteId: student.application.institute_id,
        entityType,
        entityId,
        eventType,
        recipient: r.recipient,
        channel: r.channel,
        message,
      })),
    );
  }
}

export { num };
