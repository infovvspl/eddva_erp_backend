import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { requireInstituteId } from '../../common/utils/require-institute.util';
import { FrontOfficeAuditService } from '../common/front-office-audit.service';
import { FO_ENTITY } from '../common/front-office-entities';
import { combineDateAndTime } from '../common/time.util';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { CreateAvailabilitySlotDto } from './dto/create-availability-slot.dto';
import { FoActor, foBranchOf, foScopeOf } from '../common/fo-actor';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';

@Injectable()
export class EmployeesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FrontOfficeAuditService,
    private readonly branchGate: BranchWriteGate,
  ) {}

  private async assertDepartmentExists(instituteId: string, departmentId: number) {
    const dept = await this.prisma.frontOfficeDepartment.findFirst({ where: { department_id: departmentId, institute_id: instituteId } });
    if (!dept) throw new NotFoundException(`Department #${departmentId} not found`);
    return dept;
  }

  /** Branch-wise: a person to meet belongs to one branch (NULL = the whole institute, as every one from before). */
  async create(instituteId: string, dto: CreateEmployeeDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const branch_id = foBranchOf(actor);
    if (branch_id) await this.branchGate.assertWritable(branch_id);
    await this.assertDepartmentExists(institute_id, dto.department_id);

    if (dto.email) {
      const clash = await this.prisma.frontOfficeEmployee.findFirst({ where: { email: dto.email, institute_id } });
      if (clash) throw new ConflictException(`An employee with email "${dto.email}" already exists`);
    }

    const employee = await this.prisma.frontOfficeEmployee.create({
      data: {
        institute_id,
        name: dto.name,
        department_id: dto.department_id,
        designation: dto.designation,
        email: dto.email,
        phone: dto.phone,
        branch_id,
      },
    });

    await this.audit.log({
      userId: actorId,
      entityType: FO_ENTITY.EMPLOYEE,
      entityId: String(employee.employee_id),
      action: 'create',
    });
    return employee;
  }

  /** `actor` narrows the list to the caller's branches (a platform token); omitted for a module login (whole institute). */
  async findAll(instituteId: string, params: { search?: string; departmentId?: number; page?: number; limit?: number }, actor?: FoActor) {
    const page = params.page && params.page > 0 ? params.page : 1;
    const limit = params.limit && params.limit > 0 ? Math.min(params.limit, 100) : 25;

    const where: any = { AND: [{ institute_id: requireInstituteId(instituteId) }, foScopeOf(actor, 'FrontOfficeEmployee')] };
    if (params.departmentId) where.department_id = params.departmentId;
    if (params.search) {
      where.OR = [
        { name: { contains: params.search, mode: 'insensitive' } },
        { designation: { contains: params.search, mode: 'insensitive' } },
        { email: { contains: params.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await this.prisma.$transaction([
      this.prisma.frontOfficeEmployee.findMany({
        where,
        include: { department: { select: { department_id: true, name: true } } },
        orderBy: { name: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.frontOfficeEmployee.count({ where }),
    ]);

    return { data, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  async findOne(instituteId: string, id: number, actor?: FoActor) {
    const employee = await this.prisma.frontOfficeEmployee.findFirst({
      where: { AND: [{ employee_id: id, institute_id: requireInstituteId(instituteId) }, foScopeOf(actor, 'FrontOfficeEmployee')] },
      include: { department: true },
    });
    if (!employee) throw new NotFoundException(`Employee #${id} not found`);
    return employee;
  }

  async update(instituteId: string, id: number, dto: UpdateEmployeeDto, actorId?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const existing = await this.findOne(institute_id, id, actor);
    if (existing.branch_id) await this.branchGate.assertWritable(existing.branch_id); // a closed branch is read-only

    if (dto.department_id) await this.assertDepartmentExists(institute_id, dto.department_id);
    if (dto.email && dto.email !== existing.email) {
      const clash = await this.prisma.frontOfficeEmployee.findFirst({ where: { email: dto.email, institute_id } });
      if (clash) throw new ConflictException(`An employee with email "${dto.email}" already exists`);
    }

    const updated = await this.prisma.frontOfficeEmployee.update({
      where: { employee_id: id },
      data: {
        name: dto.name,
        department_id: dto.department_id,
        designation: dto.designation,
        email: dto.email,
        phone: dto.phone,
        status: dto.status as any,
      },
    });

    await this.audit.log({
      userId: actorId,
      entityType: FO_ENTITY.EMPLOYEE,
      entityId: String(id),
      action: 'update',
      oldStatus: existing.status,
      newStatus: updated.status,
    });
    return updated;
  }

  async getAppointments(instituteId: string, employeeId: number, params: { from?: string; to?: string; status?: string }, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    await this.findOne(institute_id, employeeId, actor);
    const where: any = { host_employee_id: employeeId, institute_id };
    if (params.status) where.status = params.status;
    if (params.from || params.to) {
      where.appointment_date = {};
      if (params.from) where.appointment_date.gte = new Date(params.from);
      if (params.to) where.appointment_date.lte = new Date(params.to);
    }
    return this.prisma.frontOfficeAppointment.findMany({
      where,
      include: {
        visitor: { select: { visitor_id: true, full_name: true, phone: true, email: true, organization: true } },
        department: { select: { name: true } },
      },
      orderBy: [{ appointment_date: 'asc' }, { start_time: 'asc' }],
    });
  }

  async getAvailability(instituteId: string, employeeId: number, date?: string, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    await this.findOne(institute_id, employeeId, actor);
    const where: any = { employee_id: employeeId, institute_id };
    if (date) where.date = new Date(date);
    return this.prisma.frontOfficeAvailabilitySlot.findMany({ where, orderBy: [{ date: 'asc' }, { start_time: 'asc' }] });
  }

  async createAvailabilitySlot(instituteId: string, employeeId: number, dto: CreateAvailabilitySlotDto, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const employee = await this.findOne(institute_id, employeeId, actor);
    if (employee.branch_id) await this.branchGate.assertWritable(employee.branch_id); // a closed branch is read-only
    if (dto.start_time >= dto.end_time) {
      throw new BadRequestException('end_time must be after start_time');
    }
    return this.prisma.frontOfficeAvailabilitySlot.create({
      data: {
        institute_id,
        branch_id: employee.branch_id,
        employee_id: employeeId,
        date: new Date(dto.date),
        start_time: dto.start_time,
        end_time: dto.end_time,
        is_available: dto.is_available ?? true,
      },
    });
  }

  async updateAvailabilitySlot(instituteId: string, slotId: number, dto: Partial<CreateAvailabilitySlotDto>, actor?: FoActor) {
    const slot = await this.prisma.frontOfficeAvailabilitySlot.findFirst({ where: { AND: [{ slot_id: slotId, institute_id: requireInstituteId(instituteId) }, foScopeOf(actor, 'FrontOfficeAvailabilitySlot')] } });
    if (!slot) throw new NotFoundException(`Availability slot #${slotId} not found`);
    if (slot.branch_id) await this.branchGate.assertWritable(slot.branch_id); // a closed branch is read-only

    const start_time = dto.start_time ?? slot.start_time;
    const end_time = dto.end_time ?? slot.end_time;
    if (start_time >= end_time) {
      throw new BadRequestException('end_time must be after start_time');
    }

    return this.prisma.frontOfficeAvailabilitySlot.update({
      where: { slot_id: slotId },
      data: {
        date: dto.date ? new Date(dto.date) : undefined,
        start_time: dto.start_time,
        end_time: dto.end_time,
        is_available: dto.is_available,
      },
    });
  }

  async deleteAvailabilitySlot(instituteId: string, slotId: number, actor?: FoActor) {
    const slot = await this.prisma.frontOfficeAvailabilitySlot.findFirst({ where: { AND: [{ slot_id: slotId, institute_id: requireInstituteId(instituteId) }, foScopeOf(actor, 'FrontOfficeAvailabilitySlot')] } });
    if (!slot) throw new NotFoundException(`Availability slot #${slotId} not found`);
    if (slot.branch_id) await this.branchGate.assertWritable(slot.branch_id); // a closed branch is read-only
    await this.prisma.frontOfficeAvailabilitySlot.delete({ where: { slot_id: slotId } });
    return { deleted: true };
  }

  /**
   * Employees free for a given date/time window: has an is_available slot
   * covering the window (if any slots are configured for that employee/date
   * — employees with no configured slots for the day are treated as
   * unconstrained/available, since availability configuration is optional
   * per section 16) AND no conflicting non-cancelled appointment.
   */
  async findAvailableEmployees(instituteId: string, params: { date: string; start_time: string; end_time: string; department_id?: number }, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    if (params.start_time >= params.end_time) {
      throw new BadRequestException('end_time must be after start_time');
    }
    const windowStart = combineDateAndTime(params.date, params.start_time);
    const windowEnd = combineDateAndTime(params.date, params.end_time);
    const dateOnly = new Date(params.date);

    const employees = await this.prisma.frontOfficeEmployee.findMany({
      where: { AND: [{ status: 'ACTIVE', institute_id, department_id: params.department_id }, foScopeOf(actor, 'FrontOfficeEmployee')] },
      include: {
        availability_slots: { where: { date: dateOnly } },
        hosted_appointments: {
          where: {
            appointment_date: dateOnly,
            status: { notIn: ['cancelled', 'no_show'] },
          },
        },
      },
    });

    return employees
      .filter((emp) => {
        if (emp.availability_slots.length > 0) {
          const covered = emp.availability_slots.some(
            (slot) => slot.is_available && slot.start_time <= params.start_time && slot.end_time >= params.end_time,
          );
          if (!covered) return false;
        }
        const hasConflict = emp.hosted_appointments.some(
          (appt) => appt.start_time < windowEnd && appt.end_time > windowStart,
        );
        return !hasConflict;
      })
      .map(({ availability_slots, hosted_appointments, ...emp }) => emp);
  }
}
