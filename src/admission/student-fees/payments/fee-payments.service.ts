import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, StudentFeePayment } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { PdfService } from '../../../pdf/pdf.service';
import { AutoPostingService } from '../../../accounts/auto-posting/auto-posting.service';
import { AdmissionPlatformUser } from '../../auth/admission-auth.service';
import { AdmissionAuditService } from '../../common/admission-audit.service';
import { AdmissionNumberingService } from '../../common/admission-numbering.service';
import { ADM_ENTITY } from '../../common/admission-entities';
import { BusinessException } from '../../common/business-exception';
import { buildDateRange, buildMeta, parsePagination } from '../../common/pagination.util';
import { FeeEngineService } from '../common/fee-engine.service';
import { FeeLookupService } from '../common/fee-lookup.service';
import { addDays, feeToday, parseDateOnly } from '../common/fee-dates.util';
import { allocateOldestFirst, rupees, toPaise, type AllocationLine, type DueCharge } from '../common/fee-math.util';
import { FeeSettingsService } from '../config/fee-settings.service';
import { FeeLedgerService } from '../ledger/fee-ledger.service';
import { CollectFeeDto, QueryFeePaymentDto } from '../dto/ledger.dto';
import { escapeHtml } from '../common/fee-html.util';

export interface PaymentContext {
  channel: 'offline' | 'online';
  gateway_order_id?: string;
  gateway_payment_id?: string;
  /**
   * An online payment was already captured by the gateway, so it can never be
   * turned away: whatever cannot be matched to a current due is kept as
   * unallocated money (refundable) instead of failing.
   */
  keepOverflow?: boolean;
}

@Injectable()
export class FeePaymentsService {
  private readonly logger = new Logger(FeePaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: FeeLookupService,
    private readonly engine: FeeEngineService,
    private readonly settings: FeeSettingsService,
    private readonly numbering: AdmissionNumberingService,
    private readonly audit: AdmissionAuditService,
    private readonly ledger: FeeLedgerService,
    private readonly autoPosting: AutoPostingService,
    private readonly pdf: PdfService,
  ) {}

  /**
   * Records money received for a student and issues the receipt.
   *
   * Everything happens in one transaction under the student's row lock, so two
   * simultaneous payments (a parent paying online while the cashier collects)
   * cannot both be applied to the same due. The money is applied to specific
   * charges — the ones chosen, or the oldest dues first — and never beyond what
   * is owed. A replayed idempotency key returns the original receipt.
   */
  async record(actor: AdmissionPlatformUser, dto: CollectFeeDto, ctx: PaymentContext = { channel: 'offline' }) {
    const inst = actor.institute_id;
    const paymentDate = parseDateOnly(dto.payment_date);
    if (paymentDate.getTime() > addDays(feeToday(), 1).getTime()) {
      throw new BusinessException('INVALID_PAYMENT_DATE', 'payment_date cannot be in the future.');
    }
    const ref = dto.transaction_ref?.trim() || ctx.gateway_payment_id || '';
    if (dto.mode !== 'cash' && !ref) {
      throw new BusinessException('TRANSACTION_REF_REQUIRED', `A transaction reference is required for a ${dto.mode.replace('_', ' ')} payment.`);
    }
    const amount = toPaise(dto.amount);
    if (amount <= 0) throw new BusinessException('INVALID_AMOUNT', 'The amount must be greater than zero.');

    let replayed = false;
    let payment: StudentFeePayment;
    try {
      payment = await this.prisma.$transaction(async (tx) => {
        const student = await this.lookup.lockStudent(inst, dto.confirmation_id, tx);

        if (dto.idempotency_key) {
          const again = await tx.studentFeePayment.findUnique({
            where: { confirmation_id_idempotency_key: { confirmation_id: dto.confirmation_id, idempotency_key: dto.idempotency_key } },
          });
          if (again) {
            replayed = true;
            return again;
          }
        }
        if (ctx.gateway_payment_id) {
          const again = await tx.studentFeePayment.findUnique({ where: { gateway_payment_id: ctx.gateway_payment_id } });
          if (again) {
            replayed = true;
            return again;
          }
        }
        if (student.status !== 'confirmed') {
          throw new BusinessException('ADMISSION_CANCELLED', 'This student\'s admission has been cancelled; fees cannot be collected.');
        }

        const settings = await this.settings.get(inst, tx);
        const asOf = paymentDate.getTime() < feeToday().getTime() ? paymentDate : feeToday();
        await this.engine.refreshLateFees(tx, inst, dto.confirmation_id, asOf, actor.eddva_user_id);

        const dues: DueCharge[] = (await this.engine.balances(tx, dto.confirmation_id))
          .filter((b) => b.due > 0)
          .map((b) => ({ charge_id: b.charge_id, due_date: b.due_date, installment_no: b.installment_no, due: b.due }));
        const totalDue = dues.reduce((s, d) => s + d.due, 0);
        let lines: AllocationLine[];
        let unallocated = 0;

        if (dto.allocations?.length) {
          lines = dto.allocations.map((a) => ({ charge_id: a.charge_id, amount: toPaise(a.amount) }));
          const seen = new Set<number>();
          for (const l of lines) {
            const due = dues.find((d) => d.charge_id === l.charge_id);
            if (seen.has(l.charge_id)) throw new BusinessException('DUPLICATE_ALLOCATION', `Charge #${l.charge_id} is listed twice.`);
            seen.add(l.charge_id);
            if (ctx.keepOverflow) continue; // captured money is never turned away; what cannot be applied is kept below
            if (!due) throw new BusinessException('CHARGE_NOT_PAYABLE', `Charge #${l.charge_id} has nothing due (or is not this student's).`);
            if (l.amount > due.due) {
              throw new BusinessException('ALLOCATION_EXCEEDS_DUE', `Charge #${l.charge_id} only has ${rupees(due.due)} due.`, { due: rupees(due.due), attempted: rupees(l.amount) });
            }
          }
          if (ctx.keepOverflow) {
            lines = lines.map((l) => ({ ...l, amount: Math.min(l.amount, dues.find((d) => d.charge_id === l.charge_id)?.due ?? 0) })).filter((l) => l.amount > 0);
            unallocated = amount - lines.reduce((s, l) => s + l.amount, 0);
          } else if (lines.reduce((s, l) => s + l.amount, 0) !== amount) {
            throw new BusinessException('ALLOCATION_TOTAL_MISMATCH', 'The charges selected do not add up to the amount received.', {
              amount: rupees(amount),
              allocated: rupees(lines.reduce((s, l) => s + l.amount, 0)),
            });
          }
        } else {
          if (totalDue <= 0 && !ctx.keepOverflow) throw new BusinessException('NOTHING_DUE', 'This student has no fees due.');
          if (amount > totalDue && !ctx.keepOverflow) {
            throw new BusinessException('PAYMENT_EXCEEDS_DUE', `The payment exceeds the total due of ${rupees(totalDue)}.`, { due: rupees(totalDue), attempted: rupees(amount) });
          }
          const placed = allocateOldestFirst(dues, amount);
          lines = placed.lines;
          unallocated = placed.unallocated;
        }

        if (!settings.allow_partial_payment) {
          for (const l of lines) {
            const due = dues.find((d) => d.charge_id === l.charge_id)!;
            if (l.amount < due.due) {
              throw new BusinessException('PARTIAL_PAYMENT_NOT_ALLOWED', 'Partial payments are switched off: each fee selected must be paid in full.', { charge_id: l.charge_id, due: rupees(due.due) });
            }
          }
        }
        if (lines.length === 0 && unallocated <= 0) throw new BusinessException('NOTHING_DUE', 'This student has no fees due.');

        const created = await tx.studentFeePayment.create({
          data: {
            institute_id: inst,
            confirmation_id: dto.confirmation_id,
            receipt_number: await this.numbering.next('FEE_RECEIPT', tx, paymentDate),
            amount: new Prisma.Decimal(rupees(amount)),
            unallocated_amount: new Prisma.Decimal(rupees(unallocated)),
            payment_date: paymentDate,
            mode: dto.mode,
            channel: ctx.channel,
            transaction_ref: ref || null,
            gateway_order_id: ctx.gateway_order_id ?? null,
            gateway_payment_id: ctx.gateway_payment_id ?? null,
            idempotency_key: dto.idempotency_key ?? null,
            remarks: dto.remarks || null,
            collected_by: actor.eddva_user_id,
            collected_by_name: actor.user_name,
          },
        });
        if (lines.length > 0) {
          await tx.studentFeeAllocation.createMany({
            data: lines.map((l) => ({ institute_id: inst, charge_id: l.charge_id, payment_id: created.payment_id, amount: new Prisma.Decimal(rupees(l.amount)) })),
          });
        }
        return created;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new BusinessException('DUPLICATE_PAYMENT', 'This payment has already been recorded.', undefined, HttpStatus.CONFLICT);
      }
      throw err;
    }

    const receipt = await this.getReceipt(inst, payment.payment_id);
    if (replayed) return { replayed: true, payment, receipt };

    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_PAYMENT,
      entityId: String(payment.payment_id),
      action: 'collect',
      metadata: {
        confirmation_id: payment.confirmation_id,
        amount: payment.amount.toString(),
        mode: payment.mode,
        channel: payment.channel,
        receipt_number: payment.receipt_number,
        transaction_ref: payment.transaction_ref,
        unallocated: payment.unallocated_amount.toString(),
      },
    });

    const student = await this.lookup.student(inst, payment.confirmation_id);
    await this.ledger.notifyStudent(
      student,
      payment.payment_id,
      'fee_payment_received',
      `Receipt ${payment.receipt_number}: ₹${payment.amount.toString()} received towards fees of ${student.application.applicant.name} (${student.enrollment_number}). Thank you.`,
      ADM_ENTITY.FEE_PAYMENT,
    );
    await this.autoPosting.postTuitionFeePayment({
      instituteId: inst,
      paymentId: payment.payment_id,
      studentId: payment.confirmation_id,
      paymentDate: payment.payment_date,
      amountPaid: Number(payment.amount),
      userId: actor.eddva_user_id,
    });
    return { replayed: false, payment, receipt };
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  async findAll(instituteId: string, q: QueryFeePaymentDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const search = q.search?.trim();
    const where: Prisma.StudentFeePaymentWhereInput = {
      institute_id: instituteId,
      confirmation_id: q.confirmation_id,
      mode: q.mode,
      channel: q.channel,
      payment_date: buildDateRange(q.from, q.to),
      confirmation:
        q.program_id || q.branch_id
          ? { application: { program_id: q.program_id, program: q.branch_id ? { branch_id: q.branch_id } : undefined } }
          : undefined,
      ...(search
        ? {
            OR: [
              { receipt_number: { contains: search, mode: 'insensitive' } },
              { transaction_ref: { contains: search, mode: 'insensitive' } },
              { confirmation: { enrollment_number: { contains: search, mode: 'insensitive' } } },
              { confirmation: { application: { applicant: { name: { contains: search, mode: 'insensitive' } } } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.studentFeePayment.findMany({
        where,
        include: {
          confirmation: {
            select: {
              confirmation_id: true,
              enrollment_number: true,
              application: { select: { applicant: { select: { name: true } }, program: { select: { program_id: true, name: true } } } },
            },
          },
        },
        orderBy: [{ payment_date: 'desc' }, { payment_id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.studentFeePayment.count({ where }),
    ]);
    const refunds = await this.prisma.studentFeeRefund.groupBy({
      by: ['payment_id'],
      where: { payment_id: { in: rows.map((r) => r.payment_id) }, status: 'processed' },
      _sum: { amount: true },
    });
    const refundedBy = new Map(refunds.map((r) => [r.payment_id, r._sum.amount?.toString() ?? '0']));
    return {
      data: rows.map((r) => ({ ...r, refunded_amount: refundedBy.get(r.payment_id) ?? '0' })),
      pagination: buildMeta(total, page, limit),
    };
  }

  /** The receipt: who paid, what it was applied to, and how. Also the payload of the receipt screen and PDF. */
  async getReceipt(instituteId: string, paymentId: number) {
    const payment = await this.prisma.studentFeePayment.findFirst({
      where: { payment_id: paymentId, institute_id: instituteId },
      include: {
        allocations: {
          include: {
            charge: { select: { charge_id: true, label: true, due_date: true, installment_no: true, session: { select: { name: true } }, category: { select: { name: true, type: true } } } },
          },
          orderBy: { allocation_id: 'asc' },
        },
        refunds: { where: { status: 'processed' }, select: { refund_id: true, refund_number: true, amount: true, decided_at: true } },
      },
    });
    if (!payment) throw new NotFoundException(`Payment #${paymentId} not found`);

    const student = await this.lookup.student(instituteId, payment.confirmation_id);
    const settings = await this.settings.get(instituteId);
    const after = await this.ledger.getLedger(instituteId, payment.confirmation_id);
    const refunded = payment.refunds.reduce((s, r) => s + toPaise(r.amount), 0);

    return {
      payment_id: payment.payment_id,
      receipt_number: payment.receipt_number,
      payment_date: payment.payment_date,
      created_at: payment.created_at,
      amount: payment.amount.toString(),
      unallocated_amount: payment.unallocated_amount.toString(),
      mode: payment.mode,
      channel: payment.channel,
      transaction_ref: payment.transaction_ref,
      remarks: payment.remarks,
      collected_by_name: payment.collected_by_name,
      refunded_amount: rupees(refunded),
      refunds: payment.refunds,
      header: settings.receipt_header,
      footer: settings.receipt_footer,
      student: this.ledger.presentStudent(student),
      lines: payment.allocations.map((a) => ({
        charge_id: a.charge_id,
        label: a.charge.label,
        category: a.charge.category.name,
        academic_year: a.charge.session.name,
        due_date: a.charge.due_date,
        amount: a.amount.toString(),
      })),
      balance_due_after: after.summary.due,
    };
  }

  // ── PDF ───────────────────────────────────────────────────────────────────

  async receiptPdf(instituteId: string, paymentId: number): Promise<{ filename: string; buffer: Buffer }> {
    const r = await this.getReceipt(instituteId, paymentId);
    const fmt = (v: string | number) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const date = (v: Date) => v.toISOString().slice(0, 10);
    const rows = r.lines
      .map(
        (l) => `<tr><td>${escapeHtml(l.label)}<div class="muted">${escapeHtml(l.academic_year)} · due ${date(l.due_date)}</div></td><td class="n">${fmt(l.amount)}</td></tr>`,
      )
      .join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:12px;padding:8px}
      h1{font-size:18px;margin:0}.sub{color:#555;margin:2px 0 14px}.box{border:1px solid #ddd;padding:10px;border-radius:6px;margin-bottom:12px}
      .grid{display:flex;justify-content:space-between;gap:16px}.muted{color:#777;font-size:10px}
      table{width:100%;border-collapse:collapse;margin-top:6px}th{background:#f1f5f9;text-align:left;padding:6px}td{padding:6px;border-bottom:1px solid #eee;vertical-align:top}
      .n{text-align:right;white-space:nowrap}.total td{font-weight:bold;border-top:2px solid #111;border-bottom:none}.foot{margin-top:16px;color:#555;font-size:10px}
    </style></head><body>
      <h1>${escapeHtml(r.header || 'Fee Receipt')}</h1><p class="sub">Receipt ${escapeHtml(r.receipt_number)} · ${date(r.payment_date)}</p>
      <div class="box grid"><div><b>${escapeHtml(r.student.name)}</b><br>Enrollment ${escapeHtml(r.student.enrollment_number)}<br>${escapeHtml(r.student.program.name)}${r.student.branch ? ' · ' + escapeHtml(r.student.branch.name) : ''}</div>
      <div>Mode: <b>${escapeHtml(r.mode.replace(/_/g, ' '))}</b><br>${r.transaction_ref ? 'Ref: ' + escapeHtml(r.transaction_ref) + '<br>' : ''}Received by: ${escapeHtml(r.collected_by_name ?? '—')}</div></div>
      <table><thead><tr><th>Particulars</th><th class="n">Amount</th></tr></thead><tbody>${rows}
      ${Number(r.unallocated_amount) > 0 ? `<tr><td>Advance / unapplied</td><td class="n">${fmt(r.unallocated_amount)}</td></tr>` : ''}
      <tr class="total"><td>Total received</td><td class="n">${fmt(r.amount)}</td></tr></tbody></table>
      <p class="muted">Balance still due after this payment: ${fmt(r.balance_due_after)}</p>
      <p class="foot">${escapeHtml(r.footer || 'This is a computer-generated receipt.')}</p></body></html>`;
    return { filename: `receipt-${r.receipt_number.replace(/[^A-Za-z0-9-]/g, '_')}.pdf`, buffer: await this.pdf.generateHtmlPdf(html) };
  }
}
