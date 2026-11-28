import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { CrmAuditService } from '../common/crm-audit.service';
import { CRM_ENTITY, PageQueryDto, trim } from '../common/crm-common';
import { CrmCoreService } from '../common/crm-core.service';
import type { CrmActor } from '../common/crm-actor';
import { CrmScopeService } from '../common/crm-scope.service';
import { CrmCustomersService } from '../leads/customers.service';
import { CrmLeadsService } from '../leads/leads.service';
import { clean, num, r2 } from '../common/crm-logic';
import { buildMeta, parsePagination } from '../common/pagination.util';
import {
  dateOnly,
  isYmd,
  localYmd,
  spanRange,
  ymdOf,
} from '../common/crm-time.util';

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export class CreateSaleDto {
  @IsInt() customer_id: number;
  @IsOptional() @IsInt() lead_id?: number;
  /** Credited salesperson (default: the person recording it). */
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
  @IsNumber() @Min(0.01) @Max(100000000000) amount: number;
  @IsOptional()
  @Matches(YMD, { message: 'sale_date must be YYYY-MM-DD' })
  sale_date?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string;
  @IsOptional() @IsInt() branch_id?: number;
}

export class UpdateSaleDto {
  @IsOptional() @IsNumber() @Min(0.01) @Max(100000000000) amount?: number;
  @IsOptional()
  @Matches(YMD, { message: 'sale_date must be YYYY-MM-DD' })
  sale_date?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  description?: string;
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
  @IsOptional() @IsInt() branch_id?: number;
}

export class CancelSaleDto {
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(300) reason: string;
}

export class PaymentDto {
  @IsNumber() @Min(0.01) @Max(100000000000) amount: number;
  @IsOptional()
  @Matches(YMD, { message: 'paid_on must be YYYY-MM-DD' })
  paid_on?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(40) method?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) reference?: string;
}

export class SaleQueryDto extends PageQueryDto {
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
  @IsOptional() @IsInt() customer_id?: number;
  @IsOptional() @IsInt() branch_id?: number;
  @IsOptional() @IsIn(['active', 'cancelled']) status?: 'active' | 'cancelled';
  @IsOptional() @IsIn(['unpaid', 'partial', 'paid']) payment?:
    'unpaid' | 'partial' | 'paid';
  @IsOptional() @Matches(YMD) from?: string;
  @IsOptional() @Matches(YMD) to?: string;
}

type SaleWithPayments = Prisma.CrmSaleGetPayload<{
  include: {
    payments: true;
    customer: { select: { customer_id: true; customer_no: true; name: true } };
    lead: { select: { lead_id: true; lead_no: true; name: true } };
  };
}>;

function present(s: SaleWithPayments) {
  const paid = s.payments.reduce((n, p) => n + num(p.amount), 0);
  const amount = num(s.amount);
  return {
    ...s,
    amount,
    sale_date: ymdOf(s.sale_date),
    payments: s.payments.map((p) => ({
      ...p,
      amount: num(p.amount),
      paid_on: ymdOf(p.paid_on),
    })),
    paid,
    outstanding: s.status === 'active' ? r2(Math.max(0, amount - paid)) : 0,
    payment_status: paid <= 0 ? 'unpaid' : paid >= amount ? 'paid' : 'partial',
  };
}

const SALE_INCLUDE = {
  payments: { orderBy: { paid_on: 'asc' } },
  customer: { select: { customer_id: true, customer_no: true, name: true } },
  lead: { select: { lead_id: true, lead_no: true, name: true } },
} satisfies Prisma.CrmSaleInclude;

/** Booked sales and the payments received against them — the module's revenue record. */
@Injectable()
export class CrmSalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly audit: CrmAuditService,
    private readonly scope: CrmScopeService,
    private readonly customers: CrmCustomersService,
    private readonly leads: CrmLeadsService,
  ) {}

  private async loadSale(actor: CrmPlatformUser, id: number, forWrite = false) {
    const s = await this.prisma.crmSale.findFirst({
      where: { sale_id: id, institute_id: actor.institute_id },
      include: SALE_INCLUDE,
    });
    const vis = await this.core.visibility(actor);
    if (!s || !this.core.canSee(vis, s.user_id))
      throw new NotFoundException(`Sale #${id} not found`);
    // a sale of a closed branch can be read but not changed
    if (forWrite) await this.scope.assertWritable(actor as CrmActor, s.branch_id);
    return s;
  }

  async list(actor: CrmPlatformUser, q: SaleQueryDto) {
    const vis = await this.core.visibility(actor);
    const settings = await this.core.settings(actor.institute_id);
    const { skip, take, page, limit } = parsePagination(q);
    const ids = this.core.narrow(
      vis,
      q.user_id === 'me' ? actor.eddva_user_id : q.user_id,
    );
    const where: Prisma.CrmSaleWhereInput = {
      institute_id: actor.institute_id,
      ...(ids ? { user_id: { in: ids } } : {}),
      ...(q.customer_id ? { customer_id: q.customer_id } : {}),
      ...(q.branch_id ? { branch_id: q.branch_id } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.q
        ? {
            OR: [
              { sale_no: { contains: q.q, mode: 'insensitive' } },
              { customer: { name: { contains: q.q, mode: 'insensitive' } } },
              { description: { contains: q.q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    if (q.from || q.to) {
      where.sale_date = {
        ...(q.from ? { gte: dateOnly(q.from) } : {}),
        ...(q.to ? { lte: dateOnly(q.to) } : {}),
      };
    }
    void settings;
    const [rows, total, agg] = await this.prisma.$transaction([
      this.prisma.crmSale.findMany({
        where,
        include: SALE_INCLUDE,
        orderBy: [{ sale_date: 'desc' }, { sale_id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.crmSale.count({ where }),
      this.prisma.crmSale.aggregate({
        where: { ...where, status: 'active' },
        _sum: { amount: true },
        _count: { _all: true },
      }),
    ]);
    let data = rows.map(present);
    if (q.payment)
      data = data.filter(
        (s) => s.status === 'active' && s.payment_status === q.payment,
      );
    return {
      data,
      pagination: buildMeta(total, page, limit),
      summary: {
        active_sales: agg._count._all,
        total_amount: num(agg._sum.amount),
      },
    };
  }

  async get(actor: CrmPlatformUser, id: number) {
    return present(await this.loadSale(actor, id));
  }

  async create(actor: CrmPlatformUser, dto: CreateSaleDto) {
    const inst = actor.institute_id;
    const settings = await this.core.settings(inst);
    const customer = await this.prisma.crmCustomer.findFirst({
      where: {
        customer_id: dto.customer_id,
        institute_id: inst,
        archived_at: null,
      },
    });
    if (!customer)
      throw new BusinessException(
        'INVALID_CUSTOMER',
        'Unknown or archived customer',
      );
    // a caller kept to a branch (a platform sign-in, or a bound salesperson) can only book a sale against a customer and lead they may
    // see and change; the module login of someone with no branch is unchanged
    const kept = await this.core.branchKept(actor as CrmActor);
    if (kept) await this.customers.loadCustomer(actor, dto.customer_id, true);
    if (dto.lead_id) {
      const lead = await this.prisma.crmLead.findFirst({
        where: { lead_id: dto.lead_id, institute_id: inst },
      });
      if (!lead) throw new BusinessException('INVALID_LEAD', 'Unknown lead');
      if (kept) await this.leads.loadLead(actor, dto.lead_id, undefined, true);
    }
    const userId = dto.user_id ?? actor.eddva_user_id;
    const credited = await this.core.requireSalesperson(inst, userId, actor as CrmActor);
    const vis = await this.core.visibility(actor);
    if (!this.core.canSee(vis, userId)) {
      throw new BusinessException(
        'OUT_OF_SCOPE',
        'You can only record sales for yourself or your team',
      );
    }
    const ymd = dto.sale_date ?? localYmd(new Date(), settings.timezone);
    if (!isYmd(ymd))
      throw new BusinessException(
        'INVALID_DATE',
        'sale_date is not a valid date',
      );
    if (ymd > localYmd(new Date(Date.now() + 86400000), settings.timezone)) {
      throw new BusinessException(
        'FUTURE_SALE',
        'A sale cannot be dated in the future',
      );
    }
    await this.core.assertCommissionOpen(this.prisma, inst, userId, ymd);
    const profile = await this.core.profileOf(inst, userId);
    const saleBranch = await this.core.branchFor(actor as CrmActor, dto.branch_id, profile?.branch_id, customer.branch_id);
    const sale = await this.prisma.$transaction(async (tx) => {
      const sale_no = await this.core.nextSaleNo(tx, inst);
      return tx.crmSale.create({
        data: {
          institute_id: inst,
          sale_no,
          lead_id: dto.lead_id ?? null,
          customer_id: dto.customer_id,
          user_id: userId,
          user_name: credited.user_name,
          branch_id: saleBranch,
          amount: dto.amount,
          sale_date: dateOnly(ymd),
          description: clean(dto.description),
          created_by: actor.eddva_user_id,
        },
        include: SALE_INCLUDE,
      });
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.SALE,
      entityId: String(sale.sale_id),
      action: 'create',
      metadata: { amount: dto.amount, user_id: userId },
    });
    return present(sale);
  }

  async update(actor: CrmPlatformUser, id: number, dto: UpdateSaleDto) {
    const s = await this.loadSale(actor, id, true);
    if (s.status !== 'active')
      throw new BusinessException(
        'SALE_CANCELLED',
        'A cancelled sale cannot be edited',
        undefined,
        409,
      );
    const inst = actor.institute_id;
    const newUser = dto.user_id ?? s.user_id;
    const newYmd = dto.sale_date ?? (ymdOf(s.sale_date) as string);
    if (!isYmd(newYmd))
      throw new BusinessException(
        'INVALID_DATE',
        'sale_date is not a valid date',
      );
    // Both the month it leaves and the month it lands in must still be open.
    await this.core.assertCommissionOpen(
      this.prisma,
      inst,
      s.user_id,
      ymdOf(s.sale_date) as string,
    );
    await this.core.assertCommissionOpen(this.prisma, inst, newUser, newYmd);
    let userName = s.user_name;
    if (dto.user_id && dto.user_id !== s.user_id) {
      userName = (await this.core.requireSalesperson(inst, dto.user_id, actor as CrmActor))
        .user_name;
    }
    if (dto.amount !== undefined) {
      const paid = s.payments.reduce((n, p) => n + num(p.amount), 0);
      if (dto.amount < paid) {
        throw new BusinessException(
          'BELOW_PAID',
          `The sale cannot be less than the ${paid} already received`,
          { paid },
          409,
        );
      }
    }
    const saved = await this.prisma.crmSale.update({
      where: { sale_id: id },
      data: {
        ...(dto.amount !== undefined ? { amount: dto.amount } : {}),
        ...(dto.sale_date !== undefined
          ? { sale_date: dateOnly(dto.sale_date) }
          : {}),
        ...(dto.description !== undefined
          ? { description: clean(dto.description) }
          : {}),
        ...(dto.user_id !== undefined
          ? { user_id: dto.user_id, user_name: userName }
          : {}),
        // an edit never moves a sale to another branch on a platform sign-in
        ...(dto.branch_id !== undefined && !(actor as CrmActor).platform ? { branch_id: dto.branch_id } : {}),
      },
      include: SALE_INCLUDE,
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.SALE,
      entityId: String(id),
      action: 'update',
      metadata: { changed: Object.keys(dto) },
    });
    return present(saved);
  }

  async cancel(actor: CrmPlatformUser, id: number, dto: CancelSaleDto) {
    const s = await this.loadSale(actor, id, true);
    if (s.status !== 'active')
      throw new BusinessException(
        'SALE_CANCELLED',
        'This sale is already cancelled',
        undefined,
        409,
      );
    await this.core.assertCommissionOpen(
      this.prisma,
      actor.institute_id,
      s.user_id,
      ymdOf(s.sale_date) as string,
    );
    const claimed = await this.prisma.crmSale.updateMany({
      where: { sale_id: id, status: 'active' },
      data: {
        status: 'cancelled',
        cancelled_at: new Date(),
        cancel_reason: dto.reason,
      },
    });
    if (claimed.count === 0)
      throw new BusinessException(
        'SALE_CANCELLED',
        'This sale is already cancelled',
        undefined,
        409,
      );
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.SALE,
      entityId: String(id),
      action: 'cancel',
      reason: dto.reason,
    });
    return this.get(actor, id);
  }

  async addPayment(actor: CrmPlatformUser, saleId: number, dto: PaymentDto) {
    const s = await this.loadSale(actor, saleId, true);
    if (s.status !== 'active')
      throw new BusinessException(
        'SALE_CANCELLED',
        'Payments cannot be recorded on a cancelled sale',
        undefined,
        409,
      );
    const settings = await this.core.settings(actor.institute_id);
    const ymd = dto.paid_on ?? localYmd(new Date(), settings.timezone);
    if (!isYmd(ymd))
      throw new BusinessException(
        'INVALID_DATE',
        'paid_on is not a valid date',
      );
    await this.prisma.$transaction(async (tx) => {
      // Lock the sale row so two simultaneous payments cannot together exceed the amount.
      await tx.$queryRaw`SELECT sale_id FROM crm_sales WHERE sale_id = ${saleId} FOR UPDATE`;
      const paid = (
        await tx.crmSalePayment.aggregate({
          where: { sale_id: saleId },
          _sum: { amount: true },
        })
      )._sum.amount;
      const outstanding = r2(num(s.amount) - num(paid));
      if (dto.amount > outstanding + 0.001) {
        throw new BusinessException(
          'OVERPAYMENT',
          `Only ${outstanding} is outstanding on this sale`,
          { outstanding },
          409,
        );
      }
      await tx.crmSalePayment.create({
        data: {
          institute_id: actor.institute_id,
          sale_id: saleId,
          amount: dto.amount,
          paid_on: dateOnly(ymd),
          method: clean(dto.method),
          reference: clean(dto.reference),
          recorded_by: actor.eddva_user_id,
        },
      });
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.SALE,
      entityId: String(saleId),
      action: 'payment',
      metadata: { amount: dto.amount },
    });
    return this.get(actor, saleId);
  }

  async removePayment(
    actor: CrmPlatformUser,
    saleId: number,
    paymentId: number,
  ) {
    await this.loadSale(actor, saleId, true);
    const p = await this.prisma.crmSalePayment.findFirst({
      where: {
        payment_id: paymentId,
        sale_id: saleId,
        institute_id: actor.institute_id,
      },
    });
    if (!p) throw new NotFoundException(`Payment #${paymentId} not found`);
    await this.prisma.crmSalePayment.delete({
      where: { payment_id: paymentId },
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.SALE,
      entityId: String(saleId),
      action: 'payment.delete',
      metadata: { payment_id: paymentId, amount: num(p.amount) },
    });
    return this.get(actor, saleId);
  }

  /** Revenue booked and collected in a window (used by dashboards and reports). */
  async revenueBetween(
    instituteId: string,
    from: string,
    to: string,
    userIds?: string[],
    branchId?: number,
  ) {
    const where: Prisma.CrmSaleWhereInput = {
      institute_id: instituteId,
      status: 'active',
      sale_date: { gte: dateOnly(from), lte: dateOnly(to) },
      ...(userIds ? { user_id: { in: userIds } } : {}),
      ...(branchId ? { branch_id: branchId } : {}),
    };
    const [sales, paid] = await Promise.all([
      this.prisma.crmSale.aggregate({
        where,
        _sum: { amount: true },
        _count: { _all: true },
      }),
      this.prisma.crmSalePayment.aggregate({
        where: { sale: where },
        _sum: { amount: true },
      }),
    ]);
    return {
      count: sales._count._all,
      booked: num(sales._sum.amount),
      collected: num(paid._sum.amount),
    };
  }
}

export { spanRange };
