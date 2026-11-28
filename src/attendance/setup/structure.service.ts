import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { IsBoolean, IsInt, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { BusinessException } from '../common/business-exception';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';

// ─── DTOs ───────────────────────────────────────────────────────────────────

export class CreateBranchDto {
  @ApiProperty({ example: 'Main Campus' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiProperty({ example: 'MAIN' })
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  code: string;

  @ApiPropertyOptional({ example: 'Sector 4, Pune' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}
export class UpdateBranchDto extends PartialType(CreateBranchDto) {}

export class CreateClassDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  branch_id: number;

  @ApiProperty({ example: 'Class 5' })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name: string;

  @ApiProperty({ example: '2026-27' })
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  academic_year: string;
}
export class UpdateClassDto extends PartialType(CreateClassDto) {}

export class CreateSectionDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  class_id: number;

  @ApiProperty({ example: 'A' })
  @IsString()
  @MinLength(1)
  @MaxLength(30)
  name: string;
}
export class UpdateSectionDto {
  @ApiPropertyOptional({ example: 'B' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(30)
  name?: string;
}

export class CreateSubjectDto {
  @ApiProperty({ example: 'Mathematics' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiProperty({ example: 'MATH' })
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  code: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}
export class UpdateSubjectDto extends PartialType(CreateSubjectDto) {}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

/**
 * Branches, classes, sections and subjects — the structure attendance is
 * recorded against. Deleting anything that already has dependants is refused
 * (409) rather than cascaded, so attendance history is never orphaned.
 */
@Injectable()
export class AttendanceStructureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AttendanceAuditService,
    private readonly scope: AttendanceScopeService,
  ) {}

  // ── Branches ──

  /**
   * Lists branches; an institute with none gets a default "Main Campus" so every screen has a branch to work with.
   * On a platform sign-in the branches are the ERP branches the person reaches (each is mirrored here on first use) and no "Main
   * Campus" is made: branches are managed on the platform, not here.
   */
  async listBranches(who: AttActor | string) {
    const instituteId = typeof who === 'string' ? who : who.institute_id;
    if (typeof who !== 'string' && who.platform) {
      const r = await this.scope.reachOf(who);
      if (r.unrestricted) await this.scope.ensureMirrors(who);
      return this.prisma.attendanceBranch.findMany({
        where: { institute_id: instituteId, ...(r.unrestricted ? {} : { branch_id: { in: r.ids } }) },
        orderBy: { name: 'asc' },
      });
    }
    let rows = await this.prisma.attendanceBranch.findMany({
      where: { institute_id: instituteId },
      orderBy: { name: 'asc' },
    });
    if (rows.length === 0) {
      await this.prisma.attendanceBranch.createMany({
        data: [{ institute_id: instituteId, name: 'Main Campus', code: 'MAIN' }],
        skipDuplicates: true,
      });
      rows = await this.prisma.attendanceBranch.findMany({
        where: { institute_id: instituteId },
        orderBy: { name: 'asc' },
      });
    }
    return rows;
  }

  async createBranch(actor: AttendancePlatformUser, dto: CreateBranchDto) {
    try {
      const row = await this.prisma.attendanceBranch.create({
        data: { institute_id: actor.institute_id, ...dto, code: dto.code.toUpperCase() },
      });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.BRANCH, entityId: String(row.branch_id), action: 'create' });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`Branch code "${dto.code}" already exists`);
      throw e;
    }
  }

  async updateBranch(actor: AttendancePlatformUser, id: number, dto: UpdateBranchDto) {
    await this.getBranch(actor.institute_id, id);
    try {
      const row = await this.prisma.attendanceBranch.update({
        where: { branch_id: id },
        data: { ...dto, ...(dto.code ? { code: dto.code.toUpperCase() } : {}) },
      });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.BRANCH, entityId: String(id), action: 'update' });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`Branch code "${dto.code}" already exists`);
      throw e;
    }
  }

  async deleteBranch(actor: AttendancePlatformUser, id: number) {
    await this.getBranch(actor.institute_id, id);
    const [classes, employees, devices] = await Promise.all([
      this.prisma.attendanceClass.count({ where: { branch_id: id } }),
      this.prisma.attendanceEmployee.count({ where: { branch_id: id } }),
      this.prisma.attendanceBiometricDevice.count({ where: { branch_id: id } }),
    ]);
    if (classes + employees + devices > 0) {
      throw new BusinessException(
        'BRANCH_IN_USE',
        'This branch still has classes, employees or devices — deactivate it instead of deleting',
        { classes, employees, devices },
        409,
      );
    }
    await this.prisma.attendanceBranch.delete({ where: { branch_id: id } });
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.BRANCH, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }

  async getBranch(instituteId: string, id: number) {
    const row = await this.prisma.attendanceBranch.findFirst({ where: { branch_id: id, institute_id: instituteId } });
    if (!row) throw new NotFoundException(`Branch #${id} not found`);
    return row;
  }

  // ── Classes ──

  async listClasses(actor: AttActor, q: { branch_id?: number; academic_year?: string }) {
    const r = await this.scope.reachOf(actor);
    return this.prisma.attendanceClass.findMany({
      where: {
        AND: [
          {
            institute_id: actor.institute_id,
            ...(q.branch_id ? { branch_id: q.branch_id } : {}),
            ...(q.academic_year ? { academic_year: q.academic_year } : {}),
          },
          this.scope.branch(r),
        ],
      },
      include: {
        branch: { select: { branch_id: true, name: true, code: true } },
        sections: { orderBy: { name: 'asc' }, select: { section_id: true, name: true } },
      },
      orderBy: [{ academic_year: 'desc' }, { name: 'asc' }],
    });
  }

  async createClass(actor: AttActor, dto: CreateClassDto) {
    await this.getBranch(actor.institute_id, dto.branch_id);
    await this.scope.branchForCreate(actor, dto.branch_id);
    try {
      const row = await this.prisma.attendanceClass.create({ data: { institute_id: actor.institute_id, ...dto } });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.CLASS, entityId: String(row.class_id), action: 'create' });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw new ConflictException(`"${dto.name}" already exists for ${dto.academic_year} in this branch`);
      }
      throw e;
    }
  }

  async updateClass(actor: AttActor, id: number, dto: UpdateClassDto) {
    const existing = await this.getClass(actor, id);
    await this.scope.assertWritable(actor, existing.branch_id);
    if (actor.platform && dto.branch_id !== undefined && dto.branch_id !== existing.branch_id) {
      // an edit never moves a record to another branch on a platform sign-in
      throw new UnprocessableEntityException({ message: 'A class cannot be moved to another branch.', error: 'BRANCH_CHANGE_NOT_ALLOWED' });
    }
    if (dto.branch_id) await this.getBranch(actor.institute_id, dto.branch_id);
    try {
      const row = await this.prisma.attendanceClass.update({ where: { class_id: id }, data: dto });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.CLASS, entityId: String(id), action: 'update' });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('A class with that name already exists');
      throw e;
    }
  }

  async deleteClass(actor: AttActor, id: number) {
    const existing = await this.getClass(actor, id);
    await this.scope.assertWritable(actor, existing.branch_id);
    const sections = await this.prisma.attendanceSection.count({ where: { class_id: id } });
    if (sections > 0) {
      throw new BusinessException('CLASS_IN_USE', 'Delete or move this class\'s sections first', { sections }, 409);
    }
    await this.prisma.attendanceClass.delete({ where: { class_id: id } });
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.CLASS, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }

  /** A class by id. Given an actor, a class in a branch the person does not reach is not found. */
  async getClass(who: AttActor | string, id: number) {
    const instituteId = typeof who === 'string' ? who : who.institute_id;
    const r = typeof who === 'string' ? undefined : await this.scope.reachOf(who);
    const row = await this.prisma.attendanceClass.findFirst({
      where: { AND: [{ class_id: id, institute_id: instituteId }, r ? this.scope.branch(r) : {}] },
    });
    if (!row) throw new NotFoundException(`Class #${id} not found`);
    return row;
  }

  // ── Sections ──

  async listSections(actor: AttActor, classId?: number) {
    const r = await this.scope.reachOf(actor);
    return this.prisma.attendanceSection.findMany({
      where: { AND: [{ institute_id: actor.institute_id, ...(classId ? { class_id: classId } : {}) }, this.scope.section(r)] },
      include: {
        class: { select: { class_id: true, name: true, academic_year: true, branch_id: true } },
        _count: { select: { students: true } },
      },
      orderBy: [{ class_id: 'asc' }, { name: 'asc' }],
    });
  }

  async createSection(actor: AttActor, dto: CreateSectionDto) {
    const cls = await this.getClass(actor, dto.class_id);
    await this.scope.assertWritable(actor, cls.branch_id);
    try {
      const row = await this.prisma.attendanceSection.create({ data: { institute_id: actor.institute_id, ...dto } });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.SECTION, entityId: String(row.section_id), action: 'create' });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`Section "${dto.name}" already exists in this class`);
      throw e;
    }
  }

  async updateSection(actor: AttActor, id: number, dto: UpdateSectionDto) {
    const existing = await this.getSection(actor, id);
    await this.scope.assertWritable(actor, existing.class.branch_id);
    try {
      const row = await this.prisma.attendanceSection.update({ where: { section_id: id }, data: dto });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.SECTION, entityId: String(id), action: 'update' });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException('A section with that name already exists in this class');
      throw e;
    }
  }

  async deleteSection(actor: AttActor, id: number) {
    const existing = await this.getSection(actor, id);
    await this.scope.assertWritable(actor, existing.class.branch_id);
    const [students, records] = await Promise.all([
      this.prisma.attendanceStudent.count({ where: { section_id: id } }),
      this.prisma.attendanceStudentRecord.count({ where: { section_id: id } }),
    ]);
    if (students + records > 0) {
      throw new BusinessException(
        'SECTION_IN_USE',
        'This section has students or attendance history and cannot be deleted',
        { students, records },
        409,
      );
    }
    await this.prisma.attendanceSection.delete({ where: { section_id: id } });
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.SECTION, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }

  /** A section by id. Given an actor, a section of a class in a branch the person does not reach is not found. */
  async getSection(who: AttActor | string, id: number) {
    const instituteId = typeof who === 'string' ? who : who.institute_id;
    const r = typeof who === 'string' ? undefined : await this.scope.reachOf(who);
    const row = await this.prisma.attendanceSection.findFirst({
      where: { AND: [{ section_id: id, institute_id: instituteId }, r ? this.scope.section(r) : {}] },
      include: { class: true },
    });
    if (!row) throw new NotFoundException(`Section #${id} not found`);
    return row;
  }

  // ── Subjects ──

  listSubjects(instituteId: string, activeOnly = false) {
    return this.prisma.attendanceSubject.findMany({
      where: { institute_id: instituteId, ...(activeOnly ? { is_active: true } : {}) },
      orderBy: { name: 'asc' },
    });
  }

  async createSubject(actor: AttendancePlatformUser, dto: CreateSubjectDto) {
    try {
      const row = await this.prisma.attendanceSubject.create({
        data: { institute_id: actor.institute_id, ...dto, code: dto.code.toUpperCase() },
      });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.SUBJECT, entityId: String(row.subject_id), action: 'create' });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`Subject code "${dto.code}" already exists`);
      throw e;
    }
  }

  async updateSubject(actor: AttendancePlatformUser, id: number, dto: UpdateSubjectDto) {
    await this.getSubject(actor.institute_id, id);
    try {
      const row = await this.prisma.attendanceSubject.update({
        where: { subject_id: id },
        data: { ...dto, ...(dto.code ? { code: dto.code.toUpperCase() } : {}) },
      });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.SUBJECT, entityId: String(id), action: 'update' });
      return row;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException(`Subject code "${dto.code}" already exists`);
      throw e;
    }
  }

  async deleteSubject(actor: AttendancePlatformUser, id: number) {
    await this.getSubject(actor.institute_id, id);
    const records = await this.prisma.attendanceStudentRecord.count({ where: { subject_id: id } });
    if (records > 0) {
      throw new BusinessException(
        'SUBJECT_IN_USE',
        'This subject has attendance history — deactivate it instead of deleting',
        { records },
        409,
      );
    }
    await this.prisma.attendanceSubject.delete({ where: { subject_id: id } });
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.SUBJECT, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }

  async getSubject(instituteId: string, id: number) {
    const row = await this.prisma.attendanceSubject.findFirst({ where: { subject_id: id, institute_id: instituteId } });
    if (!row) throw new NotFoundException(`Subject #${id} not found`);
    return row;
  }
}
