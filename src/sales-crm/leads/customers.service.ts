import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { CrmAuditService } from '../common/crm-audit.service';
import {
  CRM_ENTITY,
  PageQueryDto,
  toBool,
  trim,
  emptyToUndefined,
} from '../common/crm-common';
import { CrmCoreService, Visibility } from '../common/crm-core.service';
import type { CrmActor } from '../common/crm-actor';
import { CrmScopeService } from '../common/crm-scope.service';
import {
  clean,
  isPlausiblePhone,
  normEmail,
  normPhone,
  num,
  omit,
} from '../common/crm-logic';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { CrmLeadsService } from './leads.service';

// ── DTOs ────────────────────────────────────────────────────────────────────

const TYPES = ['individual', 'organization'] as const;

export class CreateCustomerDto {
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(160) name: string;
  @IsOptional() @IsIn(TYPES as readonly string[]) type?: (typeof TYPES)[number];
  @IsOptional() @Transform(emptyToUndefined) @IsEmail() email?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) address?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) city?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) state?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  postal_code?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) notes?: string;
  @IsOptional() @IsInt() branch_id?: number;
  @IsOptional() @Transform(trim) @IsString() owner_user_id?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() allow_duplicate?: boolean;
}

export class UpdateCustomerDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name?: string;
  @IsOptional() @IsIn(TYPES as readonly string[]) type?: (typeof TYPES)[number];
  @IsOptional() @Transform(trim) @IsString() email?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300) address?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) city?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(80) state?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  postal_code?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) notes?: string;
  @IsOptional() branch_id?: number | null;
  @IsOptional() owner_user_id?: string | null;
  @IsOptional() @Transform(toBool) @IsBoolean() allow_duplicate?: boolean;
}

export class CustomerQueryDto extends PageQueryDto {
  @IsOptional() @Transform(trim) @IsString() owner_user_id?: string;
  @IsOptional() @IsInt() branch_id?: number;
  @IsOptional() @Transform(toBool) @IsBoolean() archived?: boolean;
}

export class InteractionsQueryDto {
  @IsOptional() @IsInt() @Min(1) @Max(500) limit?: number;
}

export class ContactDto {
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() customer_id?: number;
  @Transform(trim) @IsString() @IsNotEmpty() @MaxLength(120) name: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  designation?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @Transform(emptyToUndefined) @IsEmail() email?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() is_primary?: boolean;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) notes?: string;
}

export class UpdateContactDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  designation?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @Transform(trim) @IsString() email?: string;
  @IsOptional() @Transform(toBool) @IsBoolean() is_primary?: boolean;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) notes?: string;
}

export class ContactQueryDto {
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() customer_id?: number;
}

// ── Customers ───────────────────────────────────────────────────────────────

@Injectable()
export class CrmCustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly audit: CrmAuditService,
    private readonly leads: CrmLeadsService,
    private readonly scope: CrmScopeService,
  ) {}

  private scopeWhere(vis: Visibility): Prisma.CrmCustomerWhereInput {
    if (vis.all) return {};
    return {
      OR: [
        { owner_user_id: { in: vis.ids } },
        { created_by: { in: vis.ids } },
        { leads: { some: { assigned_to: { in: vis.ids } } } },
        { sales: { some: { user_id: { in: vis.ids } } } },
        // a customer of the caller's branch that nobody owns yet
        ...(vis.branchIds?.length ? [{ owner_user_id: null, branch_id: { in: vis.branchIds } }] : []),
      ],
    };
  }

  async loadCustomer(actor: CrmPlatformUser, id: number, forWrite = false) {
    const vis = await this.core.visibility(actor);
    const c = await this.prisma.crmCustomer.findFirst({
      where: {
        customer_id: id,
        institute_id: actor.institute_id,
        ...this.scopeWhere(vis),
      },
    });
    if (!c) throw new NotFoundException(`Customer #${id} not found`);
    // a customer of a closed branch can be read but not changed
    if (forWrite) await this.scope.assertWritable(actor as CrmActor, c.branch_id);
    return c;
  }

  async list(actor: CrmPlatformUser, q: CustomerQueryDto) {
    const vis = await this.core.visibility(actor);
    const { skip, take, page, limit } = parsePagination(q);
    const and: Prisma.CrmCustomerWhereInput[] = [this.scopeWhere(vis)];
    if (q.q) {
      const t = q.q.trim();
      const digits = normPhone(t);
      and.push({
        OR: [
          { name: { contains: t, mode: 'insensitive' } },
          { customer_no: { contains: t, mode: 'insensitive' } },
          { email: { contains: t, mode: 'insensitive' } },
          { phone: { contains: t } },
          ...(digits ? [{ phone_norm: { contains: digits } }] : []),
        ],
      });
    }
    const where: Prisma.CrmCustomerWhereInput = {
      institute_id: actor.institute_id,
      archived_at: q.archived ? { not: null } : null,
      ...(q.owner_user_id ? { owner_user_id: q.owner_user_id } : {}),
      ...(q.branch_id ? { branch_id: q.branch_id } : {}),
      AND: and,
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.crmCustomer.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip,
        take,
      }),
      this.prisma.crmCustomer.count({ where }),
    ]);
    const ids = rows.map((r) => r.customer_id);
    const [sales, leadCounts] = await Promise.all([
      this.prisma.crmSale.findMany({
        where: { customer_id: { in: ids }, status: 'active' },
        select: {
          customer_id: true,
          amount: true,
          payments: { select: { amount: true } },
        },
      }),
      this.prisma.crmLead.groupBy({
        by: ['customer_id'],
        where: { customer_id: { in: ids } },
        _count: { _all: true },
      }),
    ]);
    const totals = new Map<
      number,
      { sales: number; paid: number; count: number }
    >();
    for (const s of sales) {
      const t = totals.get(s.customer_id) ?? { sales: 0, paid: 0, count: 0 };
      t.sales += num(s.amount);
      t.paid += s.payments.reduce((n, p) => n + num(p.amount), 0);
      t.count += 1;
      totals.set(s.customer_id, t);
    }
    const lBy = new Map(
      leadCounts.map((l) => [l.customer_id as number, l._count._all]),
    );
    const names = await this.core.userNames(
      actor.institute_id,
      rows.map((r) => r.owner_user_id),
    );
    return {
      data: rows.map((row) => {
        const c = omit(row, 'phone_norm', 'email_norm');
        const t = totals.get(c.customer_id);
        return {
          ...c,
          owner_name: c.owner_user_id
            ? (names.get(c.owner_user_id) ?? null)
            : null,
          sale_count: t?.count ?? 0,
          total_sales: t?.sales ?? 0,
          total_paid: t?.paid ?? 0,
          outstanding: Math.max(0, (t?.sales ?? 0) - (t?.paid ?? 0)),
          lead_count: lBy.get(c.customer_id) ?? 0,
        };
      }),
      pagination: buildMeta(total, page, limit),
    };
  }

  async get(actor: CrmPlatformUser, id: number) {
    const c = await this.loadCustomer(actor, id);
    const [contacts, leads, sales] = await Promise.all([
      this.prisma.crmContact.findMany({
        where: { customer_id: id },
        orderBy: [{ is_primary: 'desc' }, { contact_id: 'asc' }],
      }),
      this.prisma.crmLead.findMany({
        where: { customer_id: id },
        include: { stage: { select: { name: true } } },
        orderBy: { created_at: 'desc' },
      }),
      this.prisma.crmSale.findMany({
        where: { customer_id: id },
        include: { payments: { select: { amount: true } } },
        orderBy: { sale_date: 'desc' },
      }),
    ]);
    const names = await this.core.userNames(actor.institute_id, [
      c.owner_user_id,
    ]);
    const active = sales.filter((s) => s.status === 'active');
    const total = active.reduce((n, s) => n + num(s.amount), 0);
    const paid = active.reduce(
      (n, s) => n + s.payments.reduce((m, p) => m + num(p.amount), 0),
      0,
    );
    const rest = omit(c, 'phone_norm', 'email_norm');
    return {
      ...rest,
      owner_name: c.owner_user_id ? (names.get(c.owner_user_id) ?? null) : null,
      contacts,
      leads: leads.map((l) => ({
        lead_id: l.lead_id,
        lead_no: l.lead_no,
        name: l.name,
        stage: l.stage.name,
        status: l.status,
        created_at: l.created_at,
      })),
      sales: sales.map(({ payments, ...s }) => {
        const p = payments.reduce((n, x) => n + num(x.amount), 0);
        return {
          ...s,
          amount: num(s.amount),
          paid: p,
          outstanding:
            s.status === 'active' ? Math.max(0, num(s.amount) - p) : 0,
        };
      }),
      totals: { sales: total, paid, outstanding: Math.max(0, total - paid) },
    };
  }

  async create(actor: CrmPlatformUser, dto: CreateCustomerDto) {
    this.validate(dto);
    const inst = actor.institute_id;
    const settings = await this.core.settings(inst);
    if (settings.duplicate_check && !dto.allow_duplicate) {
      const matches = await this.leads.findDuplicates(inst, dto, undefined, await this.core.branchKept(actor as CrmActor));
      const customerMatches = matches.filter((m) => m.type === 'customer');
      if (customerMatches.length > 0) {
        throw new BusinessException(
          'DUPLICATE_CUSTOMER',
          `A customer with these contact details already exists: ${customerMatches[0].name} (${customerMatches[0].number})`,
          { matches: customerMatches },
          409,
        );
      }
    }
    if (dto.owner_user_id)
      await this.core.requireSalesperson(inst, dto.owner_user_id, actor as CrmActor);
    if (dto.branch_id) await this.assertBranch(inst, dto.branch_id);
    const ownerProfile = dto.owner_user_id ? await this.core.profileOf(inst, dto.owner_user_id) : null;
    const branchId = await this.core.branchFor(actor as CrmActor, dto.branch_id, ownerProfile?.branch_id);
    const created = await this.prisma.$transaction(async (tx) => {
      const c = await tx.crmCustomer.create({
        data: {
          institute_id: inst,
          customer_no: `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          type: dto.type ?? 'individual',
          name: dto.name,
          email: clean(dto.email),
          email_norm: normEmail(dto.email),
          phone: clean(dto.phone),
          phone_norm: normPhone(dto.phone),
          address: clean(dto.address),
          city: clean(dto.city),
          state: clean(dto.state),
          postal_code: clean(dto.postal_code),
          notes: clean(dto.notes),
          branch_id: branchId,
          owner_user_id:
            dto.owner_user_id ??
            (this.core.isAdmin(actor) ? null : actor.eddva_user_id),
          created_by: actor.eddva_user_id,
        },
      });
      return tx.crmCustomer.update({
        where: { customer_id: c.customer_id },
        data: { customer_no: `CU-${String(c.customer_id).padStart(6, '0')}` },
      });
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.CUSTOMER,
      entityId: String(created.customer_id),
      action: 'create',
    });
    return this.get(actor, created.customer_id);
  }

  async update(actor: CrmPlatformUser, id: number, dto: UpdateCustomerDto) {
    const cur = await this.loadCustomer(actor, id, true);
    if (dto.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dto.email)) {
      throw new BusinessException('INVALID_EMAIL', 'email is not valid');
    }
    if (dto.phone && !isPlausiblePhone(dto.phone)) {
      throw new BusinessException(
        'INVALID_PHONE',
        'phone must contain 7–15 digits',
      );
    }
    const phone = dto.phone !== undefined ? clean(dto.phone) : cur.phone;
    const email = dto.email !== undefined ? clean(dto.email) : cur.email;
    if (
      (phone !== cur.phone || email !== cur.email) &&
      !dto.allow_duplicate &&
      (await this.core.settings(actor.institute_id)).duplicate_check
    ) {
      const others = await this.prisma.crmCustomer.findFirst({
        where: {
          institute_id: actor.institute_id,
          archived_at: null,
          customer_id: { not: id },
          OR: [
            ...(normPhone(phone) ? [{ phone_norm: normPhone(phone) }] : []),
            ...(normEmail(email) ? [{ email_norm: normEmail(email) }] : []),
          ],
        },
      });
      if (others) {
        throw new BusinessException(
          'DUPLICATE_CUSTOMER',
          `These contact details match ${others.name} (${others.customer_no})`,
          { customer_id: others.customer_id },
          409,
        );
      }
    }
    if (dto.owner_user_id)
      await this.core.requireSalesperson(actor.institute_id, dto.owner_user_id, actor as CrmActor);
    if (dto.branch_id)
      await this.assertBranch(actor.institute_id, dto.branch_id);
    if ((actor as CrmActor).platform && dto.branch_id !== undefined && dto.branch_id !== cur.branch_id) {
      // an edit never moves a record to another branch on a platform sign-in
      throw new UnprocessableEntityException({ message: 'A customer cannot be moved to another branch.', error: 'BRANCH_CHANGE_NOT_ALLOWED' });
    }
    await this.prisma.crmCustomer.update({
      where: { customer_id: id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        ...(dto.phone !== undefined
          ? { phone, phone_norm: normPhone(phone) }
          : {}),
        ...(dto.email !== undefined
          ? { email, email_norm: normEmail(email) }
          : {}),
        ...(dto.address !== undefined ? { address: clean(dto.address) } : {}),
        ...(dto.city !== undefined ? { city: clean(dto.city) } : {}),
        ...(dto.state !== undefined ? { state: clean(dto.state) } : {}),
        ...(dto.postal_code !== undefined
          ? { postal_code: clean(dto.postal_code) }
          : {}),
        ...(dto.notes !== undefined ? { notes: clean(dto.notes) } : {}),
        ...(dto.branch_id !== undefined ? { branch_id: dto.branch_id } : {}),
        ...(dto.owner_user_id !== undefined
          ? { owner_user_id: dto.owner_user_id }
          : {}),
      },
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.CUSTOMER,
      entityId: String(id),
      action: 'update',
      metadata: { changed: Object.keys(dto) },
    });
    return this.get(actor, id);
  }

  async archive(actor: CrmPlatformUser, id: number, archive: boolean) {
    const c = await this.loadCustomer(actor, id, true);
    if (archive === (c.archived_at !== null)) {
      throw new BusinessException(
        'NO_CHANGE',
        archive
          ? 'The customer is already archived'
          : 'The customer is not archived',
      );
    }
    await this.prisma.crmCustomer.update({
      where: { customer_id: id },
      data: { archived_at: archive ? new Date() : null },
    });
    await this.audit.log(actor, {
      entityType: CRM_ENTITY.CUSTOMER,
      entityId: String(id),
      action: archive ? 'archive' : 'restore',
    });
    return { customer_id: id, archived: archive };
  }

  /**
   * Every touchpoint with a customer — activities, follow-ups and lead history across all of
   * their leads — newest first. This is the "customer interaction history".
   */
  async interactions(
    actor: CrmPlatformUser,
    id: number,
    q: InteractionsQueryDto,
  ) {
    await this.loadCustomer(actor, id);
    const take = q.limit ?? 200;
    const leadIds = await this.prisma.crmLead.findMany({
      where: { customer_id: id },
      select: { lead_id: true, lead_no: true },
    });
    const ids = leadIds.map((l) => l.lead_id);
    const noOf = new Map(leadIds.map((l) => [l.lead_id, l.lead_no]));
    const [activities, tasks, history] = await Promise.all([
      this.prisma.crmActivity.findMany({
        where: { OR: [{ customer_id: id }, { lead_id: { in: ids } }] },
        orderBy: { occurred_at: 'desc' },
        take,
      }),
      this.prisma.crmTask.findMany({
        where: { OR: [{ customer_id: id }, { lead_id: { in: ids } }] },
        orderBy: { due_at: 'desc' },
        take,
      }),
      this.prisma.crmLeadHistory.findMany({
        where: { lead_id: { in: ids } },
        orderBy: { created_at: 'desc' },
        take,
      }),
    ]);
    const events = [
      ...activities.map((a) => ({
        kind: 'activity' as const,
        at: a.occurred_at,
        type: a.type,
        title: a.subject,
        detail: [
          a.direction,
          a.outcome,
          a.duration_minutes ? `${a.duration_minutes} min` : null,
          a.notes,
        ]
          .filter(Boolean)
          .join(' · '),
        by: a.user_name,
        lead_no: a.lead_id ? (noOf.get(a.lead_id) ?? null) : null,
      })),
      ...tasks.map((t) => ({
        kind: 'task' as const,
        at: t.due_at,
        type: t.type,
        title: t.title,
        detail: [t.status, t.outcome, t.completion_note]
          .filter(Boolean)
          .join(' · '),
        by: t.assigned_to_name,
        lead_no: t.lead_id ? (noOf.get(t.lead_id) ?? null) : null,
      })),
      ...history.map((h) => ({
        kind: 'history' as const,
        at: h.created_at,
        type: h.event_type,
        title: h.event_type.replace(/_/g, ' '),
        detail: [
          h.from_value && h.to_value
            ? `${h.from_value} → ${h.to_value}`
            : (h.to_value ?? h.from_value),
          h.note,
        ]
          .filter(Boolean)
          .join(' · '),
        by: h.actor_name,
        lead_no: noOf.get(h.lead_id) ?? null,
      })),
    ];
    return events
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, take);
  }

  private validate(dto: { phone?: string; email?: string }) {
    if (dto.phone && !isPlausiblePhone(dto.phone)) {
      throw new BusinessException(
        'INVALID_PHONE',
        'phone must contain 7–15 digits',
      );
    }
  }

  private async assertBranch(inst: string, id: number) {
    const b = await this.prisma.crmBranch.findFirst({
      where: { branch_id: id, institute_id: inst, is_active: true },
    });
    if (!b)
      throw new BusinessException(
        'INVALID_BRANCH',
        'Unknown or inactive branch',
      );
  }
}

// ── Contacts ────────────────────────────────────────────────────────────────

@Injectable()
export class CrmContactsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly leads: CrmLeadsService,
    private readonly customers: CrmCustomersService,
  ) {}

  private async assertParent(
    actor: CrmPlatformUser,
    leadId?: number | null,
    customerId?: number | null,
    forWrite = false,
  ) {
    if (!leadId && !customerId) {
      throw new BusinessException(
        'INVALID_CONTACT',
        'A contact belongs to a lead or a customer (lead_id or customer_id)',
      );
    }
    if (leadId) await this.leads.loadLead(actor, leadId, undefined, forWrite);
    if (customerId) await this.customers.loadCustomer(actor, customerId, forWrite);
  }

  async list(actor: CrmPlatformUser, q: ContactQueryDto) {
    await this.assertParent(actor, q.lead_id, q.customer_id);
    return this.prisma.crmContact.findMany({
      where: {
        institute_id: actor.institute_id,
        ...(q.lead_id ? { lead_id: q.lead_id } : {}),
        ...(q.customer_id ? { customer_id: q.customer_id } : {}),
      },
      orderBy: [{ is_primary: 'desc' }, { contact_id: 'asc' }],
    });
  }

  async create(actor: CrmPlatformUser, dto: ContactDto) {
    await this.assertParent(actor, dto.lead_id, dto.customer_id, true);
    if (!clean(dto.phone) && !clean(dto.email)) {
      throw new BusinessException(
        'INVALID_CONTACT',
        'A contact needs a phone number or an e-mail address',
      );
    }
    if (dto.phone && !isPlausiblePhone(dto.phone)) {
      throw new BusinessException(
        'INVALID_PHONE',
        'phone must contain 7–15 digits',
      );
    }
    return this.prisma.$transaction(async (tx) => {
      const siblings = await tx.crmContact.count({
        where: {
          institute_id: actor.institute_id,
          lead_id: dto.lead_id ?? null,
          customer_id: dto.customer_id ?? null,
        },
      });
      const primary = dto.is_primary === true || siblings === 0;
      if (primary) {
        await tx.crmContact.updateMany({
          where: {
            institute_id: actor.institute_id,
            lead_id: dto.lead_id ?? null,
            customer_id: dto.customer_id ?? null,
            is_primary: true,
          },
          data: { is_primary: false },
        });
      }
      return tx.crmContact.create({
        data: {
          institute_id: actor.institute_id,
          lead_id: dto.lead_id ?? null,
          customer_id: dto.customer_id ?? null,
          name: dto.name,
          designation: clean(dto.designation),
          phone: clean(dto.phone),
          email: clean(dto.email),
          is_primary: primary,
          notes: clean(dto.notes),
        },
      });
    });
  }

  async update(actor: CrmPlatformUser, id: number, dto: UpdateContactDto) {
    const c = await this.find(actor, id, true);
    if (dto.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dto.email)) {
      throw new BusinessException('INVALID_EMAIL', 'email is not valid');
    }
    if (dto.phone && !isPlausiblePhone(dto.phone)) {
      throw new BusinessException(
        'INVALID_PHONE',
        'phone must contain 7–15 digits',
      );
    }
    const phone = dto.phone !== undefined ? clean(dto.phone) : c.phone;
    const email = dto.email !== undefined ? clean(dto.email) : c.email;
    if (!phone && !email) {
      throw new BusinessException(
        'INVALID_CONTACT',
        'A contact needs a phone number or an e-mail address',
      );
    }
    if (c.is_primary && dto.is_primary === false) {
      throw new BusinessException(
        'PRIMARY_REQUIRED',
        'Make another contact primary instead — there must be one primary contact',
      );
    }
    return this.prisma.$transaction(async (tx) => {
      if (dto.is_primary === true && !c.is_primary) {
        await tx.crmContact.updateMany({
          where: {
            institute_id: actor.institute_id,
            lead_id: c.lead_id,
            customer_id: c.customer_id,
            is_primary: true,
          },
          data: { is_primary: false },
        });
      }
      return tx.crmContact.update({
        where: { contact_id: id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.designation !== undefined
            ? { designation: clean(dto.designation) }
            : {}),
          ...(dto.phone !== undefined ? { phone } : {}),
          ...(dto.email !== undefined ? { email } : {}),
          ...(dto.is_primary === true ? { is_primary: true } : {}),
          ...(dto.notes !== undefined ? { notes: clean(dto.notes) } : {}),
        },
      });
    });
  }

  async remove(actor: CrmPlatformUser, id: number) {
    const c = await this.find(actor, id, true);
    await this.prisma.$transaction(async (tx) => {
      await tx.crmContact.delete({ where: { contact_id: id } });
      if (c.is_primary) {
        const next = await tx.crmContact.findFirst({
          where: {
            institute_id: actor.institute_id,
            lead_id: c.lead_id,
            customer_id: c.customer_id,
          },
          orderBy: { contact_id: 'asc' },
        });
        if (next)
          await tx.crmContact.update({
            where: { contact_id: next.contact_id },
            data: { is_primary: true },
          });
      }
    });
    return { deleted: true };
  }

  private async find(actor: CrmPlatformUser, id: number, forWrite = false) {
    const c = await this.prisma.crmContact.findFirst({
      where: { contact_id: id, institute_id: actor.institute_id },
    });
    if (!c) throw new NotFoundException(`Contact #${id} not found`);
    await this.assertParent(actor, c.lead_id, c.customer_id, forWrite);
    return c;
  }
}
