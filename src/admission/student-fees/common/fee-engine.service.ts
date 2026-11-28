import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { FeeSettingsService, lateFeeRuleOf } from '../config/fee-settings.service';
import { computeLateFee, distributeDiscount, rupees, toPaise, type DiscountTarget } from './fee-math.util';

/** One open charge with everything derived from it, in paise. */
export interface ChargeBalance {
  charge_id: number;
  confirmation_id: number;
  session_id: number;
  category_id: number;
  installment_no: number;
  label: string;
  due_date: Date;
  late_fee_waived: boolean;
  /** original demand */
  amount: number;
  /** adjustments other than late fee and concessions (manual debits/credits) */
  manual_adjustments: number;
  /** concessions + scholarships, as a positive number */
  discounts: number;
  late_fee: number;
  payable: number;
  paid: number;
  due: number;
}

/**
 * The money rules shared by ledger, payments, refunds and the scheduler:
 * deriving balances, accruing late fees and keeping concession adjustments in
 * step with the charges that exist. Every method takes the caller's
 * transaction so it participates in the caller's student lock.
 */
@Injectable()
export class FeeEngineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: FeeSettingsService,
  ) {}

  /** Open charges of a student with live balances, oldest due date first. */
  async balances(
    tx: Prisma.TransactionClient,
    confirmationId: number,
    opts: { sessionId?: number; chargeIds?: number[] } = {},
  ): Promise<ChargeBalance[]> {
    const charges = await tx.studentFeeCharge.findMany({
      where: {
        confirmation_id: confirmationId,
        status: 'open',
        session_id: opts.sessionId,
        charge_id: opts.chargeIds ? { in: opts.chargeIds } : undefined,
      },
      include: { adjustments: { where: { voided_at: null } } },
      orderBy: [{ due_date: 'asc' }, { installment_no: 'asc' }, { charge_id: 'asc' }],
    });
    if (charges.length === 0) return [];

    const paid = await tx.studentFeeAllocation.groupBy({
      by: ['charge_id'],
      where: { charge_id: { in: charges.map((c) => c.charge_id) } },
      _sum: { amount: true },
    });
    const paidBy = new Map(paid.map((p) => [p.charge_id, toPaise(p._sum.amount)]));

    return charges.map((c) => {
      let manual = 0;
      let discounts = 0;
      let late = 0;
      for (const a of c.adjustments) {
        const v = toPaise(a.amount);
        if (a.type === 'late_fee') late += v;
        else if (a.type === 'concession' || a.type === 'scholarship') discounts += -v;
        else manual += v;
      }
      const amount = toPaise(c.amount);
      const payable = amount + manual - discounts + late;
      const p = paidBy.get(c.charge_id) ?? 0;
      return {
        charge_id: c.charge_id,
        confirmation_id: c.confirmation_id,
        session_id: c.session_id,
        category_id: c.category_id,
        installment_no: c.installment_no,
        label: c.label,
        due_date: c.due_date,
        late_fee_waived: c.late_fee_waived,
        amount,
        manual_adjustments: manual,
        discounts,
        late_fee: late,
        payable,
        paid: p,
        due: payable - p,
      };
    });
  }

  /**
   * Raises each unpaid charge's late fee to what the rules say it is as of
   * `asOf`. A late fee only ever goes up here (lowering it, or waiving it, is a
   * deliberate manual step), and a settled charge is left frozen. Returns how
   * many charges were touched.
   */
  async refreshLateFees(
    tx: Prisma.TransactionClient,
    instituteId: string,
    confirmationId: number,
    asOf: Date,
    createdBy: string | null = null,
  ): Promise<number> {
    const settings = await this.settings.get(instituteId, tx);
    const rule = lateFeeRuleOf(settings);
    if (!rule.enabled) return 0;

    let touched = 0;
    for (const b of await this.balances(tx, confirmationId)) {
      if (b.late_fee_waived || b.due <= 0) continue;
      const base = b.amount + b.manual_adjustments - b.discounts;
      const fee = computeLateFee(rule, b.due_date, asOf, base);
      if (fee <= b.late_fee) continue;

      const existing = await tx.studentFeeAdjustment.findFirst({ where: { charge_id: b.charge_id, type: 'late_fee', voided_at: null } });
      if (existing) {
        await tx.studentFeeAdjustment.update({ where: { adjustment_id: existing.adjustment_id }, data: { amount: new Prisma.Decimal(rupees(fee)) } });
      } else {
        await tx.studentFeeAdjustment.create({
          data: {
            institute_id: instituteId,
            confirmation_id: confirmationId,
            charge_id: b.charge_id,
            type: 'late_fee',
            amount: new Prisma.Decimal(rupees(fee)),
            reason: `Late fee (${rule.type.replace('_', ' ')})`,
            created_by: createdBy,
          },
        });
      }
      touched++;
    }
    return touched;
  }

  /**
   * Makes the concession/scholarship adjustments on a student's charges match
   * their approved concessions, recomputed from scratch each time so the result
   * does not depend on the order things happened in. Safe to call repeatedly.
   */
  async reconcileConcessions(tx: Prisma.TransactionClient, instituteId: string, confirmationId: number, sessionId: number): Promise<void> {
    const concessions = await tx.studentFeeConcession.findMany({
      where: { confirmation_id: confirmationId, session_id: sessionId, status: 'approved' },
      orderBy: { concession_id: 'asc' },
    });

    const charges = await this.balances(tx, confirmationId, { sessionId });
    const room = new Map<number, number>();
    for (const c of charges) {
      // Payments are treated as settling principal first, so a discount can never push a charge below what is already paid.
      room.set(c.charge_id, Math.max(0, c.amount + c.manual_adjustments - c.paid));
    }

    const desired = new Map<string, { concession: (typeof concessions)[number]; charge_id: number; paise: number }>();
    for (const con of concessions) {
      const targets: DiscountTarget[] = charges.map((c) => ({
        charge_id: c.charge_id,
        category_id: c.category_id,
        due_date: c.due_date,
        installment_no: c.installment_no,
        amount: c.amount,
        room: room.get(c.charge_id) ?? 0,
      }));
      const split = distributeDiscount(
        { mode: con.mode, value: Number(con.value), category_id: con.category_id },
        targets,
      );
      for (const [chargeId, paise] of split) {
        room.set(chargeId, (room.get(chargeId) ?? 0) - paise);
        desired.set(`${con.concession_id}:${chargeId}`, { concession: con, charge_id: chargeId, paise });
      }
    }

    const chargeIds = charges.map((c) => c.charge_id);
    const existing = await tx.studentFeeAdjustment.findMany({
      where: { charge_id: { in: chargeIds }, concession_id: { not: null }, voided_at: null },
    });
    const seen = new Set<string>();
    for (const adj of existing) {
      const key = `${adj.concession_id}:${adj.charge_id}`;
      seen.add(key);
      const want = desired.get(key);
      if (!want) {
        await tx.studentFeeAdjustment.update({ where: { adjustment_id: adj.adjustment_id }, data: { voided_at: new Date(), voided_by: 'system', reason: `${adj.reason ?? 'Concession'} (no longer applies)` } });
      } else if (toPaise(adj.amount) !== -want.paise) {
        await tx.studentFeeAdjustment.update({ where: { adjustment_id: adj.adjustment_id }, data: { amount: new Prisma.Decimal(rupees(-want.paise)) } });
      }
    }
    for (const [key, want] of desired) {
      if (seen.has(key)) continue;
      await tx.studentFeeAdjustment.create({
        data: {
          institute_id: instituteId,
          confirmation_id: confirmationId,
          charge_id: want.charge_id,
          type: want.concession.kind,
          amount: new Prisma.Decimal(rupees(-want.paise)),
          reason: want.concession.name,
          concession_id: want.concession.concession_id,
          created_by: want.concession.decided_by,
        },
      });
    }
  }
}
