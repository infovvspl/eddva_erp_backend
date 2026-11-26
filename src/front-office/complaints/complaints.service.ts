import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { requireInstituteId } from '../../common/utils/require-institute.util';
import { FrontOfficeAuditService } from '../common/front-office-audit.service';
import { FrontOfficeNotificationService } from '../notifications/front-office-notification.service';
import { FO_ENTITY } from '../common/front-office-entities';
import { CreateComplaintDto } from './dto/create-complaint.dto';
import { UpdateComplaintDto } from './dto/update-complaint.dto';
import { AssignComplaintDto } from './dto/assign-complaint.dto';
import { ChangeComplaintPriorityDto } from './dto/change-priority.dto';
import { ChangeComplaintStatusDto } from './dto/change-complaint-status.dto';
import { CreateComplaintUpdateDto } from './dto/create-complaint-update.dto';
import { EscalateComplaintDto } from './dto/escalate-complaint.dto';
import { FoActor, foBranchOf, foScopeOf } from '../common/fo-actor';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  open: ['in_progress', 'resolved', 'closed'],
  in_progress: ['resolved', 'closed', 'open'],
  resolved: ['closed', 'open'],
  closed: ['open'],
};

const PRIORITY_RANK: Record<string, number> = { low: 0, medium: 1, high: 2, critical: 3 };

@Injectable()
export class ComplaintsService {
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

  private async assertExists(instituteId: string, id: number, actor?: FoActor) {
    const complaint = await this.prisma.frontOfficeComplaint.findFirst({ where: { AND: [{ complaint_id: id, institute_id: instituteId }, foScopeOf(actor, 'FrontOfficeComplaint')] } });
    if (!complaint) throw new NotFoundException(`Complaint #${id} not found`);
    return complaint;
  }

  /** An existing complaint that is changed: found inside the caller's branches, and its branch must be open. */
  private async assertWritableExisting(instituteId: string, id: number, actor?: FoActor) {
    const complaint = await this.assertExists(instituteId, id, actor);
    if (complaint.branch_id) await this.branchGate.assertWritable(complaint.branch_id); // a closed branch is read-only
    return complaint;
  }

  private async addTimelineEntry(instituteId: string, complaintId: number, notes: string, statusChange: string | undefined, actorId?: string, branchId: string | null = null) {
    return this.prisma.frontOfficeComplaintUpdate.create({
      data: { institute_id: instituteId, complaint_id: complaintId, notes, status_change: statusChange, updated_by: actorId, branch_id: branchId },
    });
  }

  /** Branch-wise: a complaint belongs to one branch (NULL = the whole institute, as every complaint from before). */
  async create(instituteId: string, dto: CreateComplaintDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const assignee = dto.assigned_to ? await this.assertEmployeeExists(institute_id, dto.assigned_to, actor) : null;
    const branch_id: string | null = foBranchOf(actor) ?? assignee?.branch_id ?? null;
    if (branch_id) await this.branchGate.assertWritable(branch_id);

    const complaint = await this.prisma.frontOfficeComplaint.create({
      data: {
        institute_id,
        complainant_name: dto.complainant_name,
        phone: dto.phone,
        email: dto.email,
        category: dto.category,
        description: dto.description,
        priority: (dto.priority as any) ?? 'medium',
        assigned_to: dto.assigned_to,
        created_by: actorId,
        branch_id,
      },
    });

    await this.addTimelineEntry(institute_id, complaint.complaint_id, 'Complaint registered', undefined, actorId, branch_id);
    await this.audit.log({ userId: actorId, entityType: FO_ENTITY.COMPLAINT, entityId: String(complaint.complaint_id), action: 'create' });

    if (dto.assigned_to) {
      await this.notifications.send({
        instituteId: institute_id,
        entityType: 'complaint',
        entityId: complaint.complaint_id,
        eventType: 'complaint_assigned',
        recipientEmployeeId: dto.assigned_to,
        message: `New ${complaint.priority} priority complaint from ${dto.complainant_name} assigned to you.`,
      });
    }

    return complaint;
  }

  async findAll(
    instituteId: string,
    params: {
      category?: string;
      priority?: string;
      status?: string;
      assigned_to?: number;
      date_from?: string;
      date_to?: string;
      phone?: string;
      email?: string;
      page?: number;
      limit?: number;
    },
    scopeWhere: Record<string, any> = {},
    actor?: FoActor,
  ) {
    const page = params.page && params.page > 0 ? params.page : 1;
    const limit = params.limit && params.limit > 0 ? Math.min(params.limit, 100) : 25;

    const filters: any = { institute_id: requireInstituteId(instituteId) };
    if (params.category) filters.category = params.category;
    if (params.priority) filters.priority = params.priority;
    if (params.status) filters.status = params.status;
    if (params.assigned_to) filters.assigned_to = params.assigned_to;
    if (params.phone) filters.phone = { contains: params.phone };
    if (params.email) filters.email = { contains: params.email, mode: 'insensitive' };
    if (params.date_from || params.date_to) {
      filters.created_at = {};
      if (params.date_from) filters.created_at.gte = new Date(params.date_from);
      if (params.date_to) filters.created_at.lte = new Date(params.date_to);
    }

    const extra = [scopeWhere, foScopeOf(actor, 'FrontOfficeComplaint')].filter((w) => Object.keys(w).length > 0);
    const where = extra.length > 0 ? { AND: [filters, ...extra] } : filters;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.frontOfficeComplaint.findMany({
        where,
        include: { assignee: { select: { employee_id: true, name: true, department_id: true } } },
        orderBy: [{ priority: 'desc' }, { created_at: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.frontOfficeComplaint.count({ where }),
    ]);

    return { data, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  async findOne(instituteId: string, id: number, actor?: FoActor) {
    const complaint = await this.prisma.frontOfficeComplaint.findFirst({
      where: { AND: [{ complaint_id: id, institute_id: requireInstituteId(instituteId) }, foScopeOf(actor, 'FrontOfficeComplaint')] },
      include: { assignee: true, updates: { orderBy: { updated_at: 'desc' } } },
    });
    if (!complaint) throw new NotFoundException(`Complaint #${id} not found`);
    return complaint;
  }

  async update(instituteId: string, id: number, dto: UpdateComplaintDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    await this.assertWritableExisting(institute_id, id, actor);
    const updated = await this.prisma.frontOfficeComplaint.update({
      where: { complaint_id: id },
      data: { complainant_name: dto.complainant_name, phone: dto.phone, email: dto.email, category: dto.category, description: dto.description },
    });
    await this.audit.log({ userId: actorId, entityType: FO_ENTITY.COMPLAINT, entityId: String(id), action: 'update' });
    return updated;
  }

  async assign(instituteId: string, id: number, dto: AssignComplaintDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const existing = await this.assertWritableExisting(institute_id, id, actor);
    await this.assertEmployeeExists(institute_id, dto.assigned_to, actor);

    const updated = await this.prisma.frontOfficeComplaint.update({ where: { complaint_id: id }, data: { assigned_to: dto.assigned_to } });
    const action = existing.assigned_to ? 'reassign' : 'assign';

    await this.addTimelineEntry(institute_id, id, dto.reason || `Complaint ${action}ed to employee #${dto.assigned_to}`, action, actorId, existing.branch_id);
    await this.audit.log({
      userId: actorId,
      entityType: FO_ENTITY.COMPLAINT,
      entityId: String(id),
      action,
      reason: dto.reason,
      oldStatus: existing.assigned_to ? String(existing.assigned_to) : undefined,
      newStatus: String(dto.assigned_to),
    });
    await this.notifications.send({
      instituteId: institute_id,
      entityType: 'complaint',
      entityId: id,
      eventType: existing.assigned_to ? 'complaint_reassigned' : 'complaint_assigned',
      recipientEmployeeId: dto.assigned_to,
      message: `Complaint #${id} assigned to you.`,
    });

    return updated;
  }

  async changePriority(instituteId: string, id: number, dto: ChangeComplaintPriorityDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const existing = await this.assertWritableExisting(institute_id, id, actor);
    const updated = await this.prisma.frontOfficeComplaint.update({ where: { complaint_id: id }, data: { priority: dto.priority as any } });

    await this.addTimelineEntry(institute_id, id, dto.reason || `Priority changed from ${existing.priority} to ${dto.priority}`, 'priority_change', actorId, existing.branch_id);
    await this.audit.log({
      userId: actorId,
      entityType: FO_ENTITY.COMPLAINT,
      entityId: String(id),
      action: 'priority_change',
      oldStatus: existing.priority,
      newStatus: dto.priority,
      reason: dto.reason,
    });

    if (existing.assigned_to && PRIORITY_RANK[dto.priority] > PRIORITY_RANK[existing.priority]) {
      await this.notifications.send({
        instituteId: institute_id,
        entityType: 'complaint',
        entityId: id,
        eventType: 'complaint_priority_changed',
        recipientEmployeeId: existing.assigned_to,
        message: `Complaint #${id} priority raised to ${dto.priority}.`,
      });
    }

    return updated;
  }

  async changeStatus(instituteId: string, id: number, dto: ChangeComplaintStatusDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const existing = await this.assertWritableExisting(institute_id, id, actor);
    const allowed = ALLOWED_TRANSITIONS[existing.status] || [];
    if (!allowed.includes(dto.status)) {
      throw new ConflictException(`Cannot transition complaint from "${existing.status}" to "${dto.status}"`);
    }

    const updated = await this.prisma.frontOfficeComplaint.update({
      where: { complaint_id: id },
      data: { status: dto.status as any, resolved_at: dto.status === 'resolved' ? new Date() : existing.resolved_at },
    });

    const action = existing.status === dto.status ? 'status_change' : dto.status === 'open' && existing.status !== 'open' ? 'reopen' : 'status_change';
    await this.addTimelineEntry(institute_id, id, dto.reason || `Status changed from ${existing.status} to ${dto.status}`, action, actorId, existing.branch_id);
    await this.audit.log({ userId: actorId, entityType: FO_ENTITY.COMPLAINT, entityId: String(id), action, oldStatus: existing.status, newStatus: dto.status, reason: dto.reason });

    if (existing.assigned_to) {
      await this.notifications.send({
        instituteId: institute_id,
        entityType: 'complaint',
        entityId: id,
        eventType: `complaint_${dto.status}`,
        recipientEmployeeId: existing.assigned_to,
        message: `Complaint #${id} is now ${dto.status}.`,
      });
    }

    return updated;
  }

  resolve(instituteId: string, id: number, actorId?: string, actor?: FoActor) {
    return this.changeStatus(instituteId, id, { status: 'resolved' as any }, actorId, actor);
  }

  close(instituteId: string, id: number, actorId?: string, actor?: FoActor) {
    return this.changeStatus(instituteId, id, { status: 'closed' as any }, actorId, actor);
  }

  async escalate(instituteId: string, id: number, dto: EscalateComplaintDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const existing = await this.assertWritableExisting(institute_id, id, actor);
    await this.assertEmployeeExists(institute_id, dto.to_employee_id, actor);

    const nextPriority = PRIORITY_RANK[existing.priority] < PRIORITY_RANK.high ? 'high' : existing.priority;

    const updated = await this.prisma.frontOfficeComplaint.update({
      where: { complaint_id: id },
      data: { assigned_to: dto.to_employee_id, priority: nextPriority as any },
    });

    await this.addTimelineEntry(institute_id, id, dto.reason || `Escalated to employee #${dto.to_employee_id}`, 'escalated', actorId, existing.branch_id);
    await this.audit.log({
      userId: actorId,
      entityType: FO_ENTITY.COMPLAINT,
      entityId: String(id),
      action: 'escalate',
      oldStatus: existing.priority,
      newStatus: nextPriority,
      reason: dto.reason,
      metadata: { escalated_from: existing.assigned_to, escalated_to: dto.to_employee_id },
    });
    await this.notifications.send({
      instituteId: institute_id,
      entityType: 'complaint',
      entityId: id,
      eventType: 'complaint_escalated',
      recipientEmployeeId: dto.to_employee_id,
      message: `Complaint #${id} has been escalated to you.`,
    });

    return updated;
  }

  async addUpdate(instituteId: string, id: number, dto: CreateComplaintUpdateDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const complaint = await this.assertWritableExisting(institute_id, id, actor);
    const update = await this.addTimelineEntry(institute_id, id, dto.notes, undefined, actorId, complaint.branch_id);
    await this.audit.log({ userId: actorId, entityType: FO_ENTITY.COMPLAINT_UPDATE, entityId: String(update.update_id), action: 'create', metadata: { complaint_id: id } });
    return update;
  }

  async listUpdates(instituteId: string, id: number, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    await this.assertExists(institute_id, id, actor);
    return this.prisma.frontOfficeComplaintUpdate.findMany({ where: { complaint_id: id, institute_id }, orderBy: { updated_at: 'desc' } });
  }
}
