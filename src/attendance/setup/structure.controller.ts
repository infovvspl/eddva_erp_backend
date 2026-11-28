import { Controller, Delete, Get, Post, Patch, Body, Param, ParseIntPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import {
  AttendanceStructureService,
  CreateBranchDto,
  CreateClassDto,
  CreateSectionDto,
  CreateSubjectDto,
  UpdateBranchDto,
  UpdateClassDto,
  UpdateSectionDto,
  UpdateSubjectDto,
} from './structure.service';

@ApiTags('Attendance / Branches')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/branches')
export class BranchesController {
  constructor(private readonly svc: AttendanceStructureService) {}

  @Get()
  @RequirePermission({ resource: 'branches', action: 'read' })
  @RequirePlatformPermission('erp.attendance.structure.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'List branches (a default "Main Campus" is created on first use; on a platform sign-in: the ERP branches you reach)' })
  list(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.listBranches(actor);
  }

  @Post()
  @RequirePermission({ resource: 'branches', action: 'create' })
  create(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateBranchDto) {
    return this.svc.createBranch(actor, dto);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'branches', action: 'update' })
  update(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateBranchDto) {
    return this.svc.updateBranch(actor, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'branches', action: 'delete' })
  remove(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteBranch(actor, id);
  }
}

@ApiTags('Attendance / Classes & Sections')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance')
export class ClassesController {
  constructor(private readonly svc: AttendanceStructureService) {}

  @Get('classes')
  @RequirePermission({ resource: 'classes', action: 'read' })
  @RequirePlatformPermission('erp.attendance.structure.view', { scope: 'branch', anyBranch: true })
  listClasses(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Query('branch_id') branchId?: string,
    @Query('academic_year') academicYear?: string,
  ) {
    return this.svc.listClasses(actor, {
      branch_id: branchId ? Number(branchId) : undefined,
      academic_year: academicYear || undefined,
    });
  }

  @Post('classes')
  @RequirePermission({ resource: 'classes', action: 'create' })
  @RequirePlatformPermission('erp.attendance.structure.manage', { scope: 'branch', anyBranch: true })
  createClass(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateClassDto) {
    return this.svc.createClass(actor, dto);
  }

  @Patch('classes/:id')
  @RequirePermission({ resource: 'classes', action: 'update' })
  @RequirePlatformPermission('erp.attendance.structure.manage', { scope: 'branch', anyBranch: true })
  updateClass(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateClassDto) {
    return this.svc.updateClass(actor, id, dto);
  }

  @Delete('classes/:id')
  @RequirePermission({ resource: 'classes', action: 'delete' })
  @RequirePlatformPermission('erp.attendance.structure.manage', { scope: 'branch', anyBranch: true })
  deleteClass(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteClass(actor, id);
  }

  @Get('sections')
  @RequirePermission({ resource: 'classes', action: 'read' })
  @RequirePlatformPermission('erp.attendance.structure.view', { scope: 'branch', anyBranch: true })
  listSections(@AttendanceUser() actor: AttendancePlatformUser, @Query('class_id') classId?: string) {
    return this.svc.listSections(actor, classId ? Number(classId) : undefined);
  }

  @Post('sections')
  @RequirePermission({ resource: 'classes', action: 'create' })
  @RequirePlatformPermission('erp.attendance.structure.manage', { scope: 'branch', anyBranch: true })
  createSection(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateSectionDto) {
    return this.svc.createSection(actor, dto);
  }

  @Patch('sections/:id')
  @RequirePermission({ resource: 'classes', action: 'update' })
  @RequirePlatformPermission('erp.attendance.structure.manage', { scope: 'branch', anyBranch: true })
  updateSection(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateSectionDto) {
    return this.svc.updateSection(actor, id, dto);
  }

  @Delete('sections/:id')
  @RequirePermission({ resource: 'classes', action: 'delete' })
  @RequirePlatformPermission('erp.attendance.structure.manage', { scope: 'branch', anyBranch: true })
  deleteSection(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteSection(actor, id);
  }
}

@ApiTags('Attendance / Subjects')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/subjects')
export class SubjectsController {
  constructor(private readonly svc: AttendanceStructureService) {}

  @Get()
  @RequirePermission({ resource: 'subjects', action: 'read' })
  @RequirePlatformPermission('erp.attendance.structure.view', { scope: 'branch', anyBranch: true })
  list(@AttendanceUser() actor: AttendancePlatformUser, @Query('active_only') activeOnly?: string) {
    return this.svc.listSubjects(actor.institute_id, activeOnly === 'true');
  }

  @Post()
  @RequirePermission({ resource: 'subjects', action: 'create' })
  @RequirePlatformPermission('erp.attendance.subject.manage', { scope: 'all' })
  create(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateSubjectDto) {
    return this.svc.createSubject(actor, dto);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'subjects', action: 'update' })
  @RequirePlatformPermission('erp.attendance.subject.manage', { scope: 'all' })
  update(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateSubjectDto) {
    return this.svc.updateSubject(actor, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'subjects', action: 'delete' })
  @RequirePlatformPermission('erp.attendance.subject.manage', { scope: 'all' })
  remove(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteSubject(actor, id);
  }
}
