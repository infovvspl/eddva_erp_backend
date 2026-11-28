import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AdmissionPlatformUser } from '../../auth/admission-auth.service';
import { isAdmissionAdmin } from '../../common/admission-access.service';
import { AdmissionAuditService } from '../../common/admission-audit.service';
import { AdmissionNumberingService } from '../../common/admission-numbering.service';
import { ADM_ENTITY } from '../../common/admission-entities';
import { BusinessException } from '../../common/business-exception';
import { buildMeta, parsePagination } from '../../common/pagination.util';
import { FeeLookupService } from '../common/fee-lookup.service';
import { rupees, toPaise } from '../common/fee-math.util';
import { feeToday } from '../common/fee-dates.util';
import { FeeLedgerService } from '../ledger/fee-ledger.service';
import { ApproveRefundDto, CreateRefundDto, DecisionDto, QueryRefundDto } from '../dto/ledger.dto';

const INCLUDE = {
  payment: { select: { payment_id: true, receipt_number: true, amount: true, mode: true, payment_date: true } },
  confirmation: {
    select: {
      confirmation_id: true,
      enrollment_number: true,
      application: { select: { applicant: { select: { name: true } }, program: { select: { name: true } } } },
    },
  },
} satisfies Prisma.StudentFeeRefundInclude;

@Injectable()
export class FeeRefundsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: FeeLookupService,
    private readonly numbering: AdmissionNumberingService,
    private readonly audit: AdmissionAuditService,
    private readonly ledger: FeeLedgerService,
  ) {}

  /** What can still be taken back from a payment: its amount less refunds already paid out or waiting for a decision. */
  private async refundable(tx: Prisma.TransactionClient, paymentId: number, excludeRefundId?: number): Promise<number> {
    const payment = await tx.studentFeePayment.findUniqueOrThrow({ where: { payment_id: paymentId } });
    const taken = await tx.studentFeeRefund.aggregate({
      where: { payment_id: paymentId, status: { in: ['requested', 'processed'] }, refund_id: excludeRefundId ? { not: excludeRefundId } : undefined },
      _sum: { amount: true },
    });
    return toPaise(payment.amount) - toPaise(taken._sum.amount);
  }

  async request(actor: AdmissionPlatformUser, dto: CreateRefundDto) {
    const inst = actor.institute_id;
    const payment = await this.lookup.payment(inst, dto.payment_id);
    const amount = toPaise(dto.amount);
    const left = await this.refundable(this.prisma, payment.payment_id);
    if (amount > left) {
      throw new BusinessException('REFUND_EXCEEDS_PAYMENT', `Only ${rupees(left)} of this payment can still be refunded.`, { refundable: rupees(left), attempted: rupees(amount) });
    }
    const row = await this.prisma.studentFeeRefund.create({
      data: {
        institute_id: inst,
        confirmation_id: payment.confirmation_id,
        payment_id: payment.payment_id,
        amount: new Prisma.Decimal(rupees(amount)),
        reason: dto.reason,
        mode: dto.mode ?? payment.mode,
        requested_by: actor.eddva_user_id,
      },
      include: INCLUDE,
    });
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_REFUND,
      entityId: String(row.refund_id),
      action: 'request',
      newStatus: 'requested',
      reason: dto.reason,
      metadata: { payment_id: payment.payment_id, confirmation_id: payment.confirmation_id, amount: row.amount.toString() },
    });
    return row;
  }

  async findAll(instituteId: string, q: QueryRefundDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const where: Prisma.StudentFeeRefundWhereInput = { institute_id: instituteId, confirmation_id: q.confirmation_id, status: q.status };
    const [data, total] = await this.prisma.$transaction([
      this.prisma.studentFeeRefund.findMany({ where, include: INCLUDE, orderBy: { refund_id: 'desc' }, skip, take }),
      this.prisma.studentFeeRefund.count({ where }),
    ]);
    return { data, pagination: buildMeta(total, page, limit) };
  }

  async findOne(instituteId: string, id: number) {
    const row = await this.prisma.studentFeeRefund.findFirst({
      where: { refund_id: id, institute_id: instituteId },
      include: { ...INCLUDE, allocations: { include: { charge: { select: { charge_id: true, label: true } } } } },
    });
    if (!row) throw new NotFoundException(`Refund #${id} not found`);
    return row;
  }

  private assertCanDecide(actor: AdmissionPlatformUser, requestedBy: string | null) {
    if (requestedBy && requestedBy === actor.eddva_user_id && !isAdmissionAdmin(actor)) {
      throw new BusinessException('SELF_APPROVAL_NOT_ALLOWED', 'You cannot approve a refund you requested yourself.');
    }
  }

  /**
   * Approving a refund IS paying it out: the refund gets its number, and the
   * amount comes off the payment — first the part that was never applied to a
   * fee, then the fees paid most recently (their dues come back).
   */
  async approve(actor: AdmissionPlatformUser, id: number, dto: ApproveRefundDto) {
    const inst = actor.institute_id;
    const existing = await this.findOne(inst, id);
    this.assertCanDecide(actor, existing.requested_by);
    if (existing.mode !== 'cash' && !dto.transaction_ref?.trim()) {
      throw new BusinessException('TRANSACTION_REF_REQUIRED', `A payout reference is required for a ${existing.mode.replace('_', ' ')} refund.`);
    }

    await this.prisma.$transaction(async (tx) => {
      await this.lookup.lockStudent(inst, existing.confirmation_id, tx);
      const claimed = await tx.studentFeeRefund.updateMany({
        where: { refund_id: id, status: 'requested' },
        data: {
          status: 'processed',
          refund_number: await this.numbering.next('FEE_REFUND', tx, feeToday()),
          transaction_ref: dto.transaction_ref?.trim() || null,
          decided_by: actor.eddva_user_id,
          decided_at: new Date(),
          decision_note: dto.note || null,
        },
      });
      if (claimed.count === 0) throw new BusinessException('REFUND_NOT_PENDING', `This refund is already ${existing.status}.`);

      let remaining = toPaise(existing.amount);
      const payment = await tx.studentFeePayment.findUniqueOrThrow({ where: { payment_id: existing.payment_id } });
      const left = await this.refundable(tx, existing.payment_id, id);
      if (remaining > left) throw new BusinessException('REFUND_EXCEEDS_PAYMENT', `Only ${rupees(left)} of this payment can still be refunded.`);

      const fromUnapplied = Math.min(remaining, toPaise(payment.unallocated_amount));
      if (fromUnapplied > 0) {
        await tx.studentFeePayment.update({ where: { payment_id: payment.payment_id }, data: { unallocated_amount: new Prisma.Decimal(rupees(toPaise(payment.unallocated_amount) - fromUnapplied)) } });
        remaining -= fromUnapplied;
      }

      if (remaining > 0) {
        // What this payment still holds per charge = what it paid there − what earlier refunds of it took back.
        const paidOn = await tx.studentFeeAllocation.findMany({
          where: { payment_id: payment.payment_id },
          include: { charge: { select: { due_date: true, installment_no: true } } },
        });
        const takenBack = await tx.studentFeeAllocation.groupBy({
          by: ['charge_id'],
          where: { refund: { payment_id: payment.payment_id, status: 'processed', refund_id: { not: id } } },
          _sum: { amount: true },
        });
        const takenBy = new Map(takenBack.map((t) => [t.charge_id, -toPaise(t._sum.amount)]));
        const holdings = paidOn
          .map((a) => ({ charge_id: a.charge_id, held: toPaise(a.amount) - (takenBy.get(a.charge_id) ?? 0), due_date: a.charge.due_date, installment_no: a.charge.installment_no }))
          .filter((h) => h.held > 0)
          .sort((a, b) => b.due_date.getTime() - a.due_date.getTime() || b.installment_no - a.installment_no || b.charge_id - a.charge_id);

        const lines: Array<{ charge_id: number; amount: number }> = [];
        for (const h of holdings) {
          if (remaining <= 0) break;
          const take = Math.min(h.held, remaining);
          lines.push({ charge_id: h.charge_id, amount: take });
          remaining -= take;
        }
        if (remaining > 0) throw new BusinessException('REFUND_UNAPPLICABLE', 'The refund could not be matched to the fees this payment covered.');
        await tx.studentFeeAllocation.createMany({
          data: lines.map((l) => ({ institute_id: inst, charge_id: l.charge_id, refund_id: id, amount: new Prisma.Decimal(rupees(-l.amount)) })),
        });
      }
    });

    const done = await this.findOne(inst, id);
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_REFUND,
      entityId: String(id),
      action: 'approve',
      oldStatus: 'requested',
      newStatus: 'processed',
      metadata: { refund_number: done.refund_number, amount: done.amount.toString(), payment_id: done.payment_id, confirmation_id: done.confirmation_id },
    });
    const student = await this.lookup.student(inst, done.confirmation_id);
    await this.ledger.notifyStudent(
      student,
      id,
      'fee_refund_processed',
      `Refund ${done.refund_number}: ₹${done.amount.toString()} has been refunded for ${student.application.applicant.name} against receipt ${done.payment.receipt_number}.`,
      ADM_ENTITY.FEE_REFUND,
    );
    return done;
  }

  async reject(actor: AdmissionPlatformUser, id: number, dto: DecisionDto) {
    const inst = actor.institute_id;
    const existing = await this.findOne(inst, id);
    this.assertCanDecide(actor, existing.requested_by);
    if (!dto.note?.trim()) throw new BusinessException('NOTE_REQUIRED', 'Say why the refund is being rejected.');
    const result = await this.prisma.studentFeeRefund.updateMany({
      where: { refund_id: id, status: 'requested' },
      data: { status: 'rejected', decided_by: actor.eddva_user_id, decided_at: new Date(), decision_note: dto.note.trim() },
    });
    if (result.count === 0) throw new BusinessException('REFUND_NOT_PENDING', `This refund is already ${existing.status}.`);
    await this.audit.log(actor, { entityType: ADM_ENTITY.FEE_REFUND, entityId: String(id), action: 'reject', oldStatus: 'requested', newStatus: 'rejected', reason: dto.note.trim() });
    return this.findOne(inst, id);
  }
}
