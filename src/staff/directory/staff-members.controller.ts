import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  Query,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam } from '@nestjs/swagger';
import { StaffMembersService } from './staff-members.service';
import { CreateStaffMemberDto } from './dto/create-staff-member.dto';
import { UpdateStaffMemberDto } from './dto/update-staff-member.dto';
import { QueryStaffMemberDto } from './dto/query-staff-member.dto';
import { RelieveStaffMemberDto, ReinstateStaffMemberDto } from './dto/relieve-staff-member.dto';
import { ImportLmsTeacherDto } from './dto/import-lms-teacher.dto';
import { StaffJwtGuard } from '../auth/staff-jwt.guard';
import { StaffInstituteAdminViewOnlyGuard } from '../auth/staff-institute-admin-view-only.guard';
import { StaffPermissionsGuard } from '../auth/staff-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { StaffUser } from '../auth/staff-user.decorator';
import type { HrActor } from '../common/hr-actor';
import { staffScopeOf } from '../common/hr-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

@ApiTags('Staff / Directory')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(StaffJwtGuard, StaffInstituteAdminViewOnlyGuard, StaffPermissionsGuard))
@Controller('api/staff/members')
export class StaffMembersController {
  constructor(private readonly svc: StaffMembersService) {}

  @Post()
  @RequirePlatformPermission('erp.hr.member.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'create' })
  @ApiOperation({ summary: 'Add a staff member (teaching or non-teaching) to the directory' })
  create(@StaffUser() actor: HrActor, @Body() dto: CreateStaffMemberDto) {
    return this.svc.create(actor, dto);
  }

  @Post('import-from-lms')
  @RequirePlatformPermission('erp.hr.member.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'create' })
  @ApiOperation({ summary: 'Import an existing LMS teacher (no ERP record yet) as a staff member' })
  importFromLms(@StaffUser() actor: HrActor, @Body() dto: ImportLmsTeacherDto) {
    return this.svc.importFromLms(actor, dto);
  }

  @Get()
  @RequirePlatformPermission('erp.hr.member.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'read' })
  @ApiOperation({ summary: 'List staff members, filterable by type/status/department' })
  findAll(@StaffUser() actor: HrActor, @Query() query: QueryStaffMemberDto) {
    return this.svc.findAll(actor.institute_id, query, staffScopeOf(actor));
  }

  @Get(':id')
  @RequirePlatformPermission('erp.hr.member.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'read' })
  @ApiOperation({ summary: 'Get a staff member by id' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@StaffUser() actor: HrActor, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(actor.institute_id, id, staffScopeOf(actor));
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.hr.member.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'update' })
  @ApiOperation({ summary: 'Update a staff member' })
  @ApiParam({ name: 'id', example: 1 })
  update(
    @StaffUser() actor: HrActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateStaffMemberDto,
  ) {
    return this.svc.update(actor, id, dto);
  }

  @Patch(':id/relieve')
  @RequirePlatformPermission('erp.hr.member.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'relieve' })
  @ApiOperation({ summary: 'Relieve a staff member (resignation/termination)' })
  @ApiParam({ name: 'id', example: 1 })
  relieve(
    @StaffUser() actor: HrActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RelieveStaffMemberDto,
  ) {
    return this.svc.relieve(actor, id, dto);
  }

  @Patch(':id/reinstate')
  @RequirePlatformPermission('erp.hr.member.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'reinstate' })
  @ApiOperation({ summary: 'Reinstate a previously relieved staff member' })
  @ApiParam({ name: 'id', example: 1 })
  reinstate(
    @StaffUser() actor: HrActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReinstateStaffMemberDto,
  ) {
    return this.svc.reinstate(actor, id, dto);
  }
}
