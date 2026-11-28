import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AttendanceEmployeeType, AttendanceRosterStatus, Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import * as QRCode from 'qrcode';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsEmail, IsEnum, IsInt, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';

const QR_PREFIX = 'ATT-';
const newQrToken = () => QR_PREFIX + randomBytes(16).toString('hex');
const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

// ─── DTOs ───────────────────────────────────────────────────────────────────

export class CreateStudentDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  section_id: number;

  @ApiProperty({ example: 'ADM-2026-0101' })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  admission_no: string;

  @ApiProperty({ example: 'Aarav Sharma' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({ example: '12' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  roll_no?: string;

  @ApiPropertyOptional({ example: 'male' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  gender?: string;

  @ApiPropertyOptional({ example: 'Rakesh Sharma' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  guardian_name?: string;

  @ApiPropertyOptional({ example: '9876543210' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  guardian_phone?: string;

  @ApiPropertyOptional({ description: "The student's id in another module (LMS / fees), if linked" })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  student_ref?: string;

  @ApiPropertyOptional({ example: '1042', description: 'Enrollment id on the biometric devices' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  biometric_id?: string;
}

export class UpdateStudentDto extends PartialType(CreateStudentDto) {
  @ApiPropertyOptional({ enum: AttendanceRosterStatus })
  @IsOptional()
  @IsEnum(AttendanceRosterStatus)
  status?: AttendanceRosterStatus;
}

export class BulkCreateStudentsDto {
  @ApiProperty({ type: [CreateStudentDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => CreateStudentDto)
  students: CreateStudentDto[];
}

export class QueryStudentsDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() section_id?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() class_id?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() branch_id?: number;
  @ApiPropertyOptional({ enum: AttendanceRosterStatus }) @IsOptional() @IsEnum(AttendanceRosterStatus) status?: AttendanceRosterStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional({ description: 'true = only students with no biometric id yet' }) @IsOptional() @IsString() unmapped?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() page?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() limit?: number;
}

export class CreateEmployeeDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  branch_id: number;

  @ApiProperty({ example: 'EMP-014' })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  employee_code: string;

  @ApiProperty({ example: 'Meera Iyer' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({ enum: AttendanceEmployeeType, example: 'teacher' })
  @IsOptional()
  @IsEnum(AttendanceEmployeeType)
  employee_type?: AttendanceEmployeeType;

  @ApiPropertyOptional({ example: 'Science' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  department?: string;

  @ApiPropertyOptional({ example: 'PGT Physics' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  designation?: string;

  @ApiPropertyOptional({ example: 'meera@school.test' })
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: '9876500000' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;

  @ApiPropertyOptional({ description: "The person's staff id in the Staff module, if linked" })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  staff_ref?: string;

  @ApiPropertyOptional({ example: '2007' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  biometric_id?: string;
}

export class UpdateEmployeeDto extends PartialType(CreateEmployeeDto) {
  @ApiPropertyOptional({ enum: AttendanceRosterStatus })
  @IsOptional()
  @IsEnum(AttendanceRosterStatus)
  status?: AttendanceRosterStatus;
}

export class QueryEmployeesDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() branch_id?: number;
  @ApiPropertyOptional({ enum: AttendanceEmployeeType }) @IsOptional() @IsEnum(AttendanceEmployeeType) employee_type?: AttendanceEmployeeType;
  @ApiPropertyOptional({ enum: AttendanceRosterStatus }) @IsOptional() @IsEnum(AttendanceRosterStatus) status?: AttendanceRosterStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional({ description: 'true = only employees with no biometric id yet' }) @IsOptional() @IsString() unmapped?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() page?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() limit?: number;
}

const STUDENT_INCLUDE = {
  section: {
    select: {
      section_id: true,
      name: true,
      class: { select: { class_id: true, name: true, academic_year: true, branch_id: true } },
    },
  },
} satisfies Prisma.AttendanceStudentInclude;

@Injectable()
export class AttendanceRosterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AttendanceAuditService,
    private readonly scope: AttendanceScopeService,
  ) {}

  /** An edit never moves a record to another branch on a platform sign-in. */
  private noBranchMove(actor: AttActor, from: number, to: number | undefined, what: string): void {
    if (actor.platform && to !== undefined && to !== from) {
      throw new UnprocessableEntityException({ message: `${what} cannot be moved to another branch.`, error: 'BRANCH_CHANGE_NOT_ALLOWED' });
    }
  }

  // ── Students ───────────────────────────────────────────────────────────────

  async listStudents(actor: AttActor, q: QueryStudentsDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const r = await this.scope.reachOf(actor);
    const where: Prisma.AttendanceStudentWhereInput = {
      AND: [this.scope.student(r)],
      institute_id: actor.institute_id,
      ...(q.section_id ? { section_id: q.section_id } : {}),
      ...(q.unmapped === 'true' ? { biometric_id: null } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.class_id || q.branch_id
        ? { section: { class: { ...(q.class_id ? { class_id: q.class_id } : {}), ...(q.branch_id ? { branch_id: q.branch_id } : {}) } } }
        : {}),
      ...(q.search
        ? {
            OR: [
              { name: { contains: q.search, mode: 'insensitive' } },
              { admission_no: { contains: q.search, mode: 'insensitive' } },
              { roll_no: { contains: q.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.attendanceStudent.findMany({
        where,
        include: STUDENT_INCLUDE,
        orderBy: [{ section_id: 'asc' }, { roll_no: 'asc' }, { name: 'asc' }],
        skip,
        take,
      }),
      this.prisma.attendanceStudent.count({ where }),
    ]);
    return { data: rows.map(withoutQr), pagination: buildMeta(total, page, limit) };
  }

  async getStudent(actor: AttActor, id: number) {
    return withoutQr(await this.findStudent(actor, id));
  }

  private async findStudent(actor: AttActor, id: number) {
    const r = await this.scope.reachOf(actor);
    const row = await this.prisma.attendanceStudent.findFirst({
      where: { AND: [{ student_id: id, institute_id: actor.institute_id }, this.scope.student(r)] },
      include: STUDENT_INCLUDE,
    });
    if (!row) throw new NotFoundException(`Student #${id} not found`);
    return row;
  }

  /** The section must exist and, on a platform sign-in, sit in a branch the person reaches. Returns its branch. */
  private async assertSection(actor: AttActor, sectionId: number): Promise<number> {
    const r = await this.scope.reachOf(actor);
    const s = await this.prisma.attendanceSection.findFirst({
      where: { AND: [{ section_id: sectionId, institute_id: actor.institute_id }, this.scope.section(r)] },
      select: { class: { select: { branch_id: true } } },
    });
    if (!s) throw new NotFoundException(`Section #${sectionId} not found`);
    return s.class.branch_id;
  }

  private uniqueMessage(e: Prisma.PrismaClientKnownRequestError, dto: { admission_no?: string; biometric_id?: string }) {
    const target = String((e.meta as { target?: unknown })?.target ?? '');
    if (target.includes('biometric_id')) return `Biometric id "${dto.biometric_id}" is already assigned to another student`;
    return `Admission number "${dto.admission_no}" already exists`;
  }

  async createStudent(actor: AttActor, dto: CreateStudentDto) {
    const branchId = await this.assertSection(actor, dto.section_id);
    await this.scope.assertWritable(actor, branchId);
    try {
      const row = await this.prisma.attendanceStudent.create({
        data: { institute_id: actor.institute_id, ...dto, qr_token: newQrToken() },
        include: STUDENT_INCLUDE,
      });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.STUDENT, entityId: String(row.student_id), action: 'create' });
      return row;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException(this.uniqueMessage(e as Prisma.PrismaClientKnownRequestError, dto));
      throw e;
    }
  }

  /** Best-effort import: rows that fail validation of uniqueness are reported, the rest are created. */
  async bulkCreateStudents(actor: AttActor, dto: BulkCreateStudentsDto) {
    const sectionIds = [...new Set(dto.students.map((s) => s.section_id))];
    const r = await this.scope.reachOf(actor);
    const sections = await this.prisma.attendanceSection.findMany({
      where: { AND: [{ institute_id: actor.institute_id, section_id: { in: sectionIds } }, this.scope.section(r)] },
      select: { section_id: true, class: { select: { branch_id: true } } },
    });
    const validSections = new Set(sections.map((s) => s.section_id));
    for (const branchId of new Set(sections.map((s) => s.class.branch_id))) await this.scope.assertWritable(actor, branchId);

    const created: number[] = [];
    const skipped: Array<{ admission_no: string; reason: string }> = [];
    for (const s of dto.students) {
      if (!validSections.has(s.section_id)) {
        skipped.push({ admission_no: s.admission_no, reason: `Section #${s.section_id} not found` });
        continue;
      }
      try {
        const row = await this.prisma.attendanceStudent.create({
          data: { institute_id: actor.institute_id, ...s, qr_token: newQrToken() },
        });
        created.push(row.student_id);
      } catch (e) {
        if (isUnique(e)) skipped.push({ admission_no: s.admission_no, reason: this.uniqueMessage(e as Prisma.PrismaClientKnownRequestError, s) });
        else throw e;
      }
    }
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.STUDENT,
      entityId: 'bulk',
      action: 'bulk_create',
      metadata: { created: created.length, skipped: skipped.length },
    });
    return { created_count: created.length, skipped_count: skipped.length, skipped };
  }

  async updateStudent(actor: AttActor, id: number, dto: UpdateStudentDto) {
    const existing = await this.findStudent(actor, id);
    await this.scope.assertWritable(actor, existing.section.class.branch_id);
    if (dto.section_id) {
      const to = await this.assertSection(actor, dto.section_id);
      this.noBranchMove(actor, existing.section.class.branch_id, to, 'A student');
    }
    try {
      const row = await this.prisma.attendanceStudent.update({ where: { student_id: id }, data: dto, include: STUDENT_INCLUDE });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.STUDENT, entityId: String(id), action: 'update' });
      return row;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException(this.uniqueMessage(e as Prisma.PrismaClientKnownRequestError, dto));
      throw e;
    }
  }

  /** Students with attendance history are deactivated rather than deleted. */
  async deleteStudent(actor: AttActor, id: number) {
    const existing = await this.findStudent(actor, id);
    await this.scope.assertWritable(actor, existing.section.class.branch_id);
    const history = await this.prisma.attendanceStudentRecord.count({ where: { student_id: id } });
    if (history > 0) {
      await this.prisma.attendanceStudent.update({ where: { student_id: id }, data: { status: 'inactive' } });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.STUDENT, entityId: String(id), action: 'deactivate' });
      return { deleted: false, deactivated: true, reason: 'Student has attendance history' };
    }
    await this.prisma.$transaction([
      this.prisma.attendanceLeave.deleteMany({ where: { student_id: id } }),
      this.prisma.attendanceCorrection.deleteMany({ where: { student_id: id } }),
      this.prisma.attendanceBiometricPunch.deleteMany({ where: { student_id: id } }),
      this.prisma.attendanceStudent.delete({ where: { student_id: id } }),
    ]);
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.STUDENT, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }

  /** The QR payload for a student plus a rendered image, for printing ID cards. */
  async studentQr(actor: AttActor, id: number) {
    const s = await this.findStudent(actor, id);
    const svg = await QRCode.toString(s.qr_token, { type: 'svg', margin: 1, width: 240 });
    return { student_id: s.student_id, name: s.name, admission_no: s.admission_no, qr_token: s.qr_token, svg };
  }

  async rotateStudentQr(actor: AttActor, id: number) {
    const existing = await this.findStudent(actor, id);
    await this.scope.assertWritable(actor, existing.section.class.branch_id);
    await this.prisma.attendanceStudent.update({ where: { student_id: id }, data: { qr_token: newQrToken() } });
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.STUDENT, entityId: String(id), action: 'rotate_qr' });
    return this.studentQr(actor, id);
  }

  // ── Employees ──────────────────────────────────────────────────────────────

  async listEmployees(actor: AttActor, q: QueryEmployeesDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const r = await this.scope.reachOf(actor);
    const where: Prisma.AttendanceEmployeeWhereInput = {
      AND: [this.scope.employee(r)],
      institute_id: actor.institute_id,
      ...(q.branch_id ? { branch_id: q.branch_id } : {}),
      ...(q.employee_type ? { employee_type: q.employee_type } : {}),
      ...(q.unmapped === 'true' ? { biometric_id: null } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.search
        ? {
            OR: [
              { name: { contains: q.search, mode: 'insensitive' } },
              { employee_code: { contains: q.search, mode: 'insensitive' } },
              { department: { contains: q.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.attendanceEmployee.findMany({
        where,
        include: { branch: { select: { branch_id: true, name: true, code: true } } },
        orderBy: [{ name: 'asc' }],
        skip,
        take,
      }),
      this.prisma.attendanceEmployee.count({ where }),
    ]);
    return { data: rows, pagination: buildMeta(total, page, limit) };
  }

  async getEmployee(actor: AttActor, id: number) {
    const r = await this.scope.reachOf(actor);
    const row = await this.prisma.attendanceEmployee.findFirst({
      where: { AND: [{ employee_id: id, institute_id: actor.institute_id }, this.scope.employee(r)] },
      include: {
        branch: { select: { branch_id: true, name: true, code: true } },
        assignments: { include: { shift: true }, orderBy: { effective_from: 'desc' }, take: 10 },
      },
    });
    if (!row) throw new NotFoundException(`Employee #${id} not found`);
    return row;
  }

  private async assertBranch(instituteId: string, branchId: number) {
    const b = await this.prisma.attendanceBranch.findFirst({ where: { branch_id: branchId, institute_id: instituteId } });
    if (!b) throw new NotFoundException(`Branch #${branchId} not found`);
  }

  private employeeUniqueMessage(e: Prisma.PrismaClientKnownRequestError, dto: { employee_code?: string; biometric_id?: string }) {
    const target = String((e.meta as { target?: unknown })?.target ?? '');
    if (target.includes('biometric_id')) return `Biometric id "${dto.biometric_id}" is already assigned to another employee`;
    return `Employee code "${dto.employee_code}" already exists`;
  }

  async createEmployee(actor: AttActor, dto: CreateEmployeeDto) {
    await this.assertBranch(actor.institute_id, dto.branch_id);
    await this.scope.branchForCreate(actor, dto.branch_id);
    try {
      const row = await this.prisma.attendanceEmployee.create({ data: { institute_id: actor.institute_id, ...dto } });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.EMPLOYEE, entityId: String(row.employee_id), action: 'create' });
      return row;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException(this.employeeUniqueMessage(e as Prisma.PrismaClientKnownRequestError, dto));
      throw e;
    }
  }

  async updateEmployee(actor: AttActor, id: number, dto: UpdateEmployeeDto) {
    const existing = await this.getEmployee(actor, id);
    await this.scope.assertWritable(actor, existing.branch_id);
    this.noBranchMove(actor, existing.branch_id, dto.branch_id, 'An employee');
    if (dto.branch_id) await this.assertBranch(actor.institute_id, dto.branch_id);
    try {
      const row = await this.prisma.attendanceEmployee.update({ where: { employee_id: id }, data: dto });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.EMPLOYEE, entityId: String(id), action: 'update' });
      return row;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException(this.employeeUniqueMessage(e as Prisma.PrismaClientKnownRequestError, dto));
      throw e;
    }
  }

  async deleteEmployee(actor: AttActor, id: number) {
    const existing = await this.getEmployee(actor, id);
    await this.scope.assertWritable(actor, existing.branch_id);
    const history = await this.prisma.attendanceStaffRecord.count({ where: { employee_id: id } });
    if (history > 0) {
      await this.prisma.attendanceEmployee.update({ where: { employee_id: id }, data: { status: 'inactive' } });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.EMPLOYEE, entityId: String(id), action: 'deactivate' });
      return { deleted: false, deactivated: true, reason: 'Employee has attendance history' };
    }
    await this.prisma.$transaction([
      this.prisma.attendanceShiftAssignment.deleteMany({ where: { employee_id: id } }),
      this.prisma.attendanceLeave.deleteMany({ where: { employee_id: id } }),
      this.prisma.attendanceCorrection.deleteMany({ where: { employee_id: id } }),
      this.prisma.attendanceBiometricPunch.deleteMany({ where: { employee_id: id } }),
      this.prisma.attendanceEmployee.delete({ where: { employee_id: id } }),
    ]);
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.EMPLOYEE, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }
}

/** The QR token is a credential (anyone holding it can check the student in) — list views don't expose it. */
function withoutQr<T extends { qr_token: string }>(row: T): Omit<T, 'qr_token'> {
  const { qr_token: _omit, ...rest } = row;
  void _omit;
  return rest;
}
