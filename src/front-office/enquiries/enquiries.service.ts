import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { requireInstituteId } from '../../common/utils/require-institute.util';
import { FrontOfficeAuditService } from '../common/front-office-audit.service';
import { FrontOfficeNotificationService } from '../notifications/front-office-notification.service';
import { FO_ENTITY } from '../common/front-office-entities';
import { CreateEnquiryDto } from './dto/create-enquiry.dto';
import { UpdateEnquiryDto } from './dto/update-enquiry.dto';
import { AssignEnquiryDto } from './dto/assign-enquiry.dto';
import { ChangeEnquiryStatusDto } from './dto/change-enquiry-status.dto';
import { CreateFollowupDto } from './dto/create-followup.dto';
import { FoActor, foBranchOf, foScopeOf } from '../common/fo-actor';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  open: ['in_progress', 'closed'],
  in_progress: ['closed'],
  closed: [],
};

@Injectable()
export class EnquiriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FrontOfficeAuditService,
    private readonly notifications: FrontOfficeNotificationService,
    private readonly branchGate: BranchWriteGate,
  ) {}

  private async assertEmployeeExists(instituteId: string, employeeId: number, actor?: FoActor) {
    const employee = await this.prisma.frontOfficeEmployee.findFirst({ where: { AND: [{ employee_id: employeeId, institute_id: instituteId }, foScopeOf(actor, 'FrontOfficeEmployee')] } });
    if (!employee) throw new NotFoundException(`Employee #${employeeId} not found`);
    return employee;
  }

  /** Branch-wise: an enquiry belongs to one branch (NULL = the whole institute, as every enquiry from before). */
  async create(instituteId: string, dto: CreateEnquiryDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const assignee = dto.assigned_to ? await this.assertEmployeeExists(institute_id, dto.assigned_to, actor) : null;
    const branch_id: string | null = foBranchOf(actor) ?? assignee?.branch_id ?? null;
    if (branch_id) await this.branchGate.assertWritable(branch_id);

    const enquiry = await this.prisma.frontOfficeEnquiry.create({
      data: {
        institute_id,
        enquirer_name: dto.enquirer_name,
        phone: dto.phone,
        email: dto.email,
        source: dto.source as any,
        category: dto.category,
        description: dto.description,
        assigned_to: dto.assigned_to,
        created_by: actorId,
        branch_id,
      },
    });

    await this.audit.log({ userId: actorId, entityType: FO_ENTITY.ENQUIRY, entityId: String(enquiry.enquiry_id), action: 'create' });

    if (dto.assigned_to) {
      await this.notifications.send({
        instituteId: institute_id,
        entityType: 'enquiry',
        entityId: enquiry.enquiry_id,
        eventType: 'enquiry_assigned',
        recipientEmployeeId: dto.assigned_to,
        message: `New enquiry from ${dto.enquirer_name} assigned to you.`,
      });
    }

    return enquiry;
  }

  async findAll(
    instituteId: string,
    params: {
      source?: string;
      category?: string;
      status?: string;
      assigned_to?: number;
      search?: string;
      created_from?: string;
      created_to?: string;
      page?: number;
      limit?: number;
      sort?: string;
    },
    scopeWhere: Record<string, any> = {},
    actor?: FoActor,
  ) {
    const page = params.page && params.page > 0 ? params.page : 1;
    const limit = params.limit && params.limit > 0 ? Math.min(params.limit, 100) : 25;

    const filters: any = { institute_id: requireInstituteId(instituteId) };
    if (params.source) filters.source = params.source;
    if (params.category) filters.category = params.category;
    if (params.status) filters.status = params.status;
    if (params.assigned_to) filters.assigned_to = params.assigned_to;
    if (params.created_from || params.created_to) {
      filters.created_at = {};
      if (params.created_from) filters.created_at.gte = new Date(params.created_from);
      if (params.created_to) filters.created_at.lte = new Date(params.created_to);
    }
    if (params.search) {
      filters.OR = [
        { enquirer_name: { contains: params.search, mode: 'insensitive' } },
        { phone: { contains: params.search, mode: 'insensitive' } },
        { email: { contains: params.search, mode: 'insensitive' } },
      ];
    }

    const extra = [scopeWhere, foScopeOf(actor, 'FrontOfficeEnquiry')].filter((w) => Object.keys(w).length > 0);
    const where = extra.length > 0 ? { AND: [filters, ...extra] } : filters;

    const [sortField, sortDir] = (params.sort || 'created_at:desc').split(':');

    const [data, total] = await this.prisma.$transaction([
      this.prisma.frontOfficeEnquiry.findMany({
        where,
        include: { assignee: { select: { employee_id: true, name: true, department_id: true } } },
        orderBy: { [sortField]: sortDir === 'asc' ? 'asc' : 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.frontOfficeEnquiry.count({ where }),
    ]);

    return { data, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  async findOne(instituteId: string, id: number, actor?: FoActor) {
    const enquiry = await this.prisma.frontOfficeEnquiry.findFirst({
      where: { AND: [{ enquiry_id: id, institute_id: requireInstituteId(instituteId) }, foScopeOf(actor, 'FrontOfficeEnquiry')] },
      include: { assignee: true, followups: { orderBy: { followup_date: 'desc' } } },
    });
    if (!enquiry) throw new NotFoundException(`Enquiry #${id} not found`);
    return enquiry;
  }

  private async assertExists(instituteId: string, id: number, actor?: FoActor) {
    const enquiry = await this.prisma.frontOfficeEnquiry.findFirst({ where: { AND: [{ enquiry_id: id, institute_id: instituteId }, foScopeOf(actor, 'FrontOfficeEnquiry')] } });
    if (!enquiry) throw new NotFoundException(`Enquiry #${id} not found`);
    return enquiry;
  }

  /** An existing enquiry that is changed: found inside the caller's branches, and its branch must be open. */
  private async assertWritableExisting(instituteId: string, id: number, actor?: FoActor) {
    const enquiry = await this.assertExists(instituteId, id, actor);
    if (enquiry.branch_id) await this.branchGate.assertWritable(enquiry.branch_id); // a closed branch is read-only
    return enquiry;
  }

  async update(instituteId: string, id: number, dto: UpdateEnquiryDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    await this.assertWritableExisting(institute_id, id, actor);
    const updated = await this.prisma.frontOfficeEnquiry.update({
      where: { enquiry_id: id },
      data: {
        enquirer_name: dto.enquirer_name,
        phone: dto.phone,
        email: dto.email,
        source: dto.source as any,
        category: dto.category,
        description: dto.description,
      },
    });
    await this.audit.log({ userId: actorId, entityType: FO_ENTITY.ENQUIRY, entityId: String(id), action: 'update' });
    return updated;
  }

  async assign(instituteId: string, id: number, dto: AssignEnquiryDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const existing = await this.assertWritableExisting(institute_id, id, actor);
    await this.assertEmployeeExists(institute_id, dto.assigned_to, actor);

    const updated = await this.prisma.frontOfficeEnquiry.update({
      where: { enquiry_id: id },
      data: { assigned_to: dto.assigned_to },
    });

    await this.audit.log({
      userId: actorId,
      entityType: FO_ENTITY.ENQUIRY,
      entityId: String(id),
      action: existing.assigned_to ? 'reassign' : 'assign',
      reason: dto.reason,
      oldStatus: existing.assigned_to ? String(existing.assigned_to) : undefined,
      newStatus: String(dto.assigned_to),
    });

    await this.notifications.send({
      instituteId: institute_id,
      entityType: 'enquiry',
      entityId: id,
      eventType: existing.assigned_to ? 'enquiry_reassigned' : 'enquiry_assigned',
      recipientEmployeeId: dto.assigned_to,
      message: `Enquiry #${id} from ${existing.enquirer_name} assigned to you.`,
    });

    return updated;
  }

  async changeStatus(instituteId: string, id: number, dto: ChangeEnquiryStatusDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const existing = await this.assertWritableExisting(institute_id, id, actor);
    const allowed = ALLOWED_TRANSITIONS[existing.status] || [];
    if (!allowed.includes(dto.status)) {
      throw new ConflictException(`Cannot transition enquiry from "${existing.status}" to "${dto.status}"`);
    }

    const updated = await this.prisma.frontOfficeEnquiry.update({
      where: { enquiry_id: id },
      data: { status: dto.status as any },
    });

    await this.audit.log({
      userId: actorId,
      entityType: FO_ENTITY.ENQUIRY,
      entityId: String(id),
      action: 'status_change',
      oldStatus: existing.status,
      newStatus: dto.status,
      reason: dto.reason,
    });

    if (dto.status === 'closed' && existing.assigned_to) {
      await this.notifications.send({
        instituteId: institute_id,
        entityType: 'enquiry',
        entityId: id,
        eventType: 'enquiry_closed',
        recipientEmployeeId: existing.assigned_to,
        message: `Enquiry #${id} has been closed.`,
      });
    }

    return updated;
  }

  async createFollowup(instituteId: string, enquiryId: number, dto: CreateFollowupDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const enquiry = await this.assertWritableExisting(institute_id, enquiryId, actor);
    if (enquiry.status === 'closed') {
      throw new ConflictException('Cannot add a follow-up to a closed enquiry — reopen it via a status change first');
    }
    if (dto.next_followup_date && dto.followup_date && dto.next_followup_date < dto.followup_date) {
      throw new BadRequestException('next_followup_date cannot be before followup_date');
    }

    const followup = await this.prisma.frontOfficeEnquiryFollowup.create({
      data: {
        institute_id,
        enquiry_id: enquiryId,
        notes: dto.notes,
        followup_date: dto.followup_date ? new Date(dto.followup_date) : new Date(),
        next_followup_date: dto.next_followup_date ? new Date(dto.next_followup_date) : null,
        updated_by: actorId,
        branch_id: enquiry.branch_id,
      },
    });

    if (enquiry.status === 'open') {
      await this.prisma.frontOfficeEnquiry.update({ where: { enquiry_id: enquiryId }, data: { status: 'in_progress' } });
    }

    await this.audit.log({
      userId: actorId,
      entityType: FO_ENTITY.ENQUIRY_FOLLOWUP,
      entityId: String(followup.followup_id),
      action: 'create',
      metadata: { enquiry_id: enquiryId },
    });

    return followup;
  }

  async listFollowups(instituteId: string, enquiryId: number, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    await this.assertExists(institute_id, enquiryId, actor);
    return this.prisma.frontOfficeEnquiryFollowup.findMany({ where: { enquiry_id: enquiryId, institute_id }, orderBy: { followup_date: 'desc' } });
  }

  async upcomingFollowups(instituteId: string, withinDays = 7, actor?: FoActor) {
    const now = new Date();
    const until = new Date(now);
    until.setDate(until.getDate() + withinDays);
    return this.prisma.frontOfficeEnquiryFollowup.findMany({
      where: { AND: [{ institute_id: requireInstituteId(instituteId), next_followup_date: { gte: now, lte: until } }, foScopeOf(actor, 'FrontOfficeEnquiryFollowup')] },
      include: { enquiry: { select: { enquiry_id: true, enquirer_name: true, status: true, assigned_to: true } } },
      orderBy: { next_followup_date: 'asc' },
    });
  }

  async overdueFollowups(instituteId: string, actor?: FoActor) {
    const now = new Date();
    return this.prisma.frontOfficeEnquiryFollowup.findMany({
      where: { AND: [{ institute_id: requireInstituteId(instituteId), next_followup_date: { lt: now }, enquiry: { status: { not: 'closed' } } }, foScopeOf(actor, 'FrontOfficeEnquiryFollowup')] },
      include: { enquiry: { select: { enquiry_id: true, enquirer_name: true, status: true, assigned_to: true } } },
      orderBy: { next_followup_date: 'asc' },
    });
  }

  async history(instituteId: string, id: number, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    await this.assertExists(institute_id, id, actor);
    return this.audit.getLogsForEntity(FO_ENTITY.ENQUIRY, String(id));
  }
}
