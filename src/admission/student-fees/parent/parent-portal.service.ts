import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { ADM_ENTITY } from '../../common/admission-entities';
import { FeeSettingsService } from '../config/fee-settings.service';
import { FeeLedgerService } from '../ledger/fee-ledger.service';
import { FeePaymentsService } from '../payments/fee-payments.service';
import { FeeOnlineService } from './fee-online.service';
import { ParentAuthService, type ParentIdentity } from './parent-auth.service';

/** Everything a parent sees. It deliberately leaves out staff identities and internal notes. */
@Injectable()
export class ParentPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: ParentAuthService,
    private readonly ledger: FeeLedgerService,
    private readonly payments: FeePaymentsService,
    private readonly settings: FeeSettingsService,
    private readonly online: FeeOnlineService,
  ) {}

  private async linkedIds(parent: ParentIdentity): Promise<number[]> {
    const links = await this.prisma.admissionParentStudent.findMany({
      where: { parent_id: parent.parent_id, confirmation: { status: 'confirmed' } },
      select: { confirmation_id: true },
    });
    return links.map((l) => l.confirmation_id);
  }

  /** The parent's children with their fee position at a glance. */
  async students(parent: ParentIdentity) {
    const ids = await this.linkedIds(parent);
    return Promise.all(ids.map(async (id) => {
      const l = await this.ledger.getLedger(parent.institute_id, id);
      const open = l.charges.filter((c) => c.state === 'pending' || c.state === 'partial' || c.state === 'overdue');
      return {
        confirmation_id: id,
        name: l.student.name,
        enrollment_number: l.student.enrollment_number,
        program: l.student.program.name,
        branch: l.student.branch?.name ?? null,
        summary: {
          payable: l.summary.payable,
          paid: l.summary.paid,
          due: l.summary.due,
          overdue: l.summary.overdue,
        },
        next_due_date: open.length ? open[0].due_date : null,
        has_overdue: Number(l.summary.overdue) > 0,
      };
    }));
  }

  /** Full fee detail of one child: dues, payment history, concessions, and how they may pay. */
  async studentFees(parent: ParentIdentity, confirmationId: number) {
    await this.auth.assertLinked(parent, confirmationId);
    const l = await this.ledger.getLedger(parent.institute_id, confirmationId);
    const s = await this.settings.get(parent.institute_id);
    return {
      student: {
        confirmation_id: l.student.confirmation_id,
        name: l.student.name,
        enrollment_number: l.student.enrollment_number,
        program: l.student.program.name,
        branch: l.student.branch?.name ?? null,
      },
      summary: l.summary,
      charges: l.charges
        .filter((c) => c.status === 'open')
        .map((c) => ({
          charge_id: c.charge_id,
          label: c.label,
          category: c.category.name,
          academic_year: c.session.name,
          due_date: c.due_date,
          amount: c.amount,
          discounts: c.discounts,
          late_fee: c.late_fee,
          payable: c.payable,
          paid: c.paid,
          due: c.due,
          state: c.state,
          days_overdue: c.days_overdue,
        })),
      payments: l.payments.map((p) => ({
        payment_id: p.payment_id,
        receipt_number: p.receipt_number,
        payment_date: p.payment_date,
        amount: p.amount.toString(),
        mode: p.mode,
        channel: p.channel,
        transaction_ref: p.transaction_ref,
      })),
      refunds: l.refunds
        .filter((r) => r.status !== 'rejected')
        .map((r) => ({ refund_id: r.refund_id, refund_number: r.refund_number, amount: r.amount.toString(), status: r.status, requested_at: r.requested_at, decided_at: r.decided_at })),
      concessions: l.concessions
        .filter((c) => c.status === 'approved' || c.status === 'pending')
        .map((c) => ({ concession_id: c.concession_id, name: c.name, kind: c.kind, status: c.status, mode: c.mode, value: c.value.toString(), academic_year: c.session.name })),
      payment_options: {
        online_enabled: s.allow_online_payment && this.online.gatewayConfigured(),
        gateway_configured: this.online.gatewayConfigured(),
        allow_partial_payment: s.allow_partial_payment,
        min_online_amount: s.min_online_amount.toString(),
      },
    };
  }

  /** A receipt the parent owns; anything else is "not found" so receipt numbers cannot be probed. */
  async receipt(parent: ParentIdentity, paymentId: number) {
    const payment = await this.prisma.studentFeePayment.findFirst({
      where: { payment_id: paymentId, institute_id: parent.institute_id, confirmation: { parent_links: { some: { parent_id: parent.parent_id } } } },
      select: { payment_id: true },
    });
    if (!payment) throw new NotFoundException('Receipt not found');
    return this.payments.getReceipt(parent.institute_id, paymentId);
  }

  async receiptPdf(parent: ParentIdentity, paymentId: number) {
    await this.receipt(parent, paymentId);
    return this.payments.receiptPdf(parent.institute_id, paymentId);
  }

  /** Reminders, receipts, refund and concession notices for the parent's children, newest first. */
  async notifications(parent: ParentIdentity) {
    const ids = await this.linkedIds(parent);
    if (ids.length === 0) return [];
    const [charges, payments, refunds, concessions] = await Promise.all([
      this.prisma.studentFeeCharge.findMany({ where: { confirmation_id: { in: ids } }, select: { charge_id: true } }),
      this.prisma.studentFeePayment.findMany({ where: { confirmation_id: { in: ids } }, select: { payment_id: true } }),
      this.prisma.studentFeeRefund.findMany({ where: { confirmation_id: { in: ids } }, select: { refund_id: true } }),
      this.prisma.studentFeeConcession.findMany({ where: { confirmation_id: { in: ids } }, select: { concession_id: true } }),
    ]);
    const since = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000);
    const or: Prisma.AdmissionNotificationWhereInput[] = [
      { entity_type: ADM_ENTITY.FEE_CHARGE, entity_id: { in: charges.map((c) => c.charge_id) } },
      { entity_type: ADM_ENTITY.FEE_PAYMENT, entity_id: { in: payments.map((p) => p.payment_id) } },
      { entity_type: ADM_ENTITY.FEE_REFUND, entity_id: { in: refunds.map((r) => r.refund_id) } },
      { entity_type: ADM_ENTITY.FEE_CONCESSION, entity_id: { in: concessions.map((c) => c.concession_id) } },
    ];
    const rows = await this.prisma.admissionNotification.findMany({
      where: { institute_id: parent.institute_id, created_at: { gte: since }, OR: or },
      orderBy: { created_at: 'desc' },
      take: 200,
      select: { notification_id: true, entity_type: true, entity_id: true, event_type: true, message: true, created_at: true },
    });
    // Each event is queued once per contact (guardian, email, phone) — show it once.
    const seen = new Set<string>();
    return rows
      .filter((r) => {
        const key = `${r.entity_type}:${r.entity_id}:${r.event_type}:${r.message}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 50)
      .map((r) => ({ id: r.notification_id, kind: r.event_type, message: r.message, created_at: r.created_at, payment_id: r.entity_type === ADM_ENTITY.FEE_PAYMENT ? r.entity_id : null }));
  }
}
