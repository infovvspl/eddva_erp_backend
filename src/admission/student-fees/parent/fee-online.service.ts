import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { BusinessException } from '../../common/business-exception';
import { RazorpayService } from '../../fees/razorpay.service';
import { FeeEngineService } from '../common/fee-engine.service';
import { FeeLookupService } from '../common/fee-lookup.service';
import { feeToday, isoDate } from '../common/fee-dates.util';
import { rupees, toPaise } from '../common/fee-math.util';
import { FeeSettingsService } from '../config/fee-settings.service';
import { FeePaymentsService } from '../payments/fee-payments.service';
import { ParentCreateOrderDto, ParentVerifyPaymentDto } from '../dto/parent.dto';
import { ParentAuthService, type ParentIdentity } from './parent-auth.service';

interface PlanLine {
  charge_id: number;
  amount: number;
}

/** Online fee payment through the gateway: create an order for chosen dues, then verify and record it. */
@Injectable()
export class FeeOnlineService {
  private readonly logger = new Logger(FeeOnlineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: FeeLookupService,
    private readonly engine: FeeEngineService,
    private readonly settings: FeeSettingsService,
    private readonly payments: FeePaymentsService,
    private readonly razorpay: RazorpayService,
    private readonly auth: ParentAuthService,
  ) {}

  /** Whether the gateway is configured, so the UI can say so instead of failing at checkout. */
  gatewayConfigured(): boolean {
    return !!process.env.RAZORPAY_KEY_ID && !!process.env.RAZORPAY_KEY_SECRET;
  }

  async createOrder(parent: ParentIdentity, confirmationId: number, dto: ParentCreateOrderDto) {
    await this.auth.assertLinked(parent, confirmationId);
    const inst = parent.institute_id;
    const settings = await this.settings.get(inst);
    if (!this.gatewayConfigured()) {
      throw new BusinessException('GATEWAY_NOT_CONFIGURED', 'Online payment is not set up yet. Please pay at the school office.');
    }
    if (!settings.allow_online_payment) {
      throw new BusinessException('ONLINE_PAYMENTS_DISABLED', 'Online payment is not available right now. Please pay at the school office.');
    }
    if (!dto.pay_all && !dto.allocations?.length) {
      throw new BusinessException('NOTHING_SELECTED', 'Choose what to pay, or pay everything that is due.');
    }

    // Late fees are brought up to date first so the amount the parent sees is the amount that will be due.
    const dues = await this.prisma.$transaction(async (tx) => {
      const student = await this.lookup.lockStudent(inst, confirmationId, tx);
      if (student.status !== 'confirmed') throw new BusinessException('ADMISSION_CANCELLED', 'This admission has been cancelled.');
      await this.engine.refreshLateFees(tx, inst, confirmationId, feeToday(), this.auth.asActor(parent).eddva_user_id);
      return (await this.engine.balances(tx, confirmationId)).filter((b) => b.due > 0);
    });
    const totalDue = dues.reduce((s, d) => s + d.due, 0);
    if (totalDue <= 0) throw new BusinessException('NOTHING_DUE', 'There are no fees due.');

    const plan: PlanLine[] = [];
    if (dto.pay_all) {
      for (const d of dues) plan.push({ charge_id: d.charge_id, amount: d.due });
    } else {
      const seen = new Set<number>();
      for (const a of dto.allocations ?? []) {
        const due = dues.find((d) => d.charge_id === a.charge_id);
        if (seen.has(a.charge_id)) throw new BusinessException('DUPLICATE_ALLOCATION', `Fee #${a.charge_id} is listed twice.`);
        seen.add(a.charge_id);
        if (!due) throw new BusinessException('CHARGE_NOT_PAYABLE', `Fee #${a.charge_id} has nothing due.`);
        const amount = toPaise(a.amount);
        if (amount > due.due) throw new BusinessException('ALLOCATION_EXCEEDS_DUE', `Only ${rupees(due.due)} is due on "${due.label}".`, { due: rupees(due.due) });
        if (!settings.allow_partial_payment && amount < due.due) {
          throw new BusinessException('PARTIAL_PAYMENT_NOT_ALLOWED', 'Partial payments are not allowed: pay each selected fee in full.');
        }
        plan.push({ charge_id: a.charge_id, amount });
      }
    }
    const total = plan.reduce((s, l) => s + l.amount, 0);
    const min = toPaise(settings.min_online_amount);
    if (total < min && total < totalDue) {
      throw new BusinessException('BELOW_MINIMUM', `The smallest online payment is ₹${rupees(min)} (or the full amount if less is due).`, { minimum: rupees(min) });
    }

    const gateway = await this.razorpay.createOrder(total / 100, `fee-${confirmationId}-${Date.now()}`);
    const order = await this.prisma.studentFeeOnlineOrder.create({
      data: {
        institute_id: inst,
        confirmation_id: confirmationId,
        gateway_order_id: gateway.orderId,
        amount: new Prisma.Decimal(rupees(total)),
        plan: plan.map((l) => ({ charge_id: l.charge_id, amount: l.amount / 100 })),
        created_by: `PARENT:${parent.parent_id}`,
      },
    });
    return { order_id: order.order_id, ...gateway, total: rupees(total), lines: plan.map((l) => ({ charge_id: l.charge_id, amount: rupees(l.amount) })) };
  }

  async verify(parent: ParentIdentity, confirmationId: number, dto: ParentVerifyPaymentDto) {
    await this.auth.assertLinked(parent, confirmationId);
    const inst = parent.institute_id;
    const order = await this.prisma.studentFeeOnlineOrder.findFirst({
      where: { gateway_order_id: dto.razorpay_order_id, confirmation_id: confirmationId, institute_id: inst },
    });
    if (!order) throw new BusinessException('ORDER_NOT_FOUND', 'This payment does not belong to the selected student.');

    // Already applied (the parent refreshed, or the gateway callback fired twice): hand back the same receipt.
    if (order.status === 'paid' && order.payment_id) {
      return { replayed: true, receipt: await this.payments.getReceipt(inst, order.payment_id) };
    }

    this.razorpay.verifySignature(dto.razorpay_order_id, dto.razorpay_payment_id, dto.razorpay_signature);
    // Never trust the client for the amount: read it back from the gateway.
    const captured = await this.razorpay.fetchOrderAmount(dto.razorpay_order_id);
    if (toPaise(captured) !== toPaise(order.amount)) {
      this.logger.error(`Order ${order.gateway_order_id}: gateway amount ${captured} differs from ${order.amount.toString()}`);
      throw new BusinessException('AMOUNT_MISMATCH', 'The amount paid does not match the order. Please contact the school.');
    }

    const plan = (order.plan as unknown as PlanLine[]).map((l) => ({ charge_id: l.charge_id, amount: l.amount }));
    const result = await this.payments.record(
      this.auth.asActor(parent),
      {
        confirmation_id: confirmationId,
        amount: Number(order.amount),
        payment_date: isoDate(feeToday()),
        mode: 'online',
        transaction_ref: dto.razorpay_payment_id,
        allocations: plan,
        idempotency_key: dto.razorpay_payment_id,
        remarks: 'Paid online by parent',
      },
      // The gateway has the money already, so this cannot be refused for racing an offline payment.
      { channel: 'online', gateway_order_id: dto.razorpay_order_id, gateway_payment_id: dto.razorpay_payment_id, keepOverflow: true },
    );
    await this.prisma.studentFeeOnlineOrder.update({
      where: { order_id: order.order_id },
      data: { status: 'paid', payment_id: result.payment.payment_id, paid_at: new Date() },
    });
    return result;
  }
}
