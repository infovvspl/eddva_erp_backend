import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { StaffPlatformUser } from '../auth/staff-auth.service';
import { StaffInstituteAdminViewOnlyGuard } from '../auth/staff-institute-admin-view-only.guard';
import { StaffJwtGuard } from '../auth/staff-jwt.guard';
import { StaffPermissionsGuard } from '../auth/staff-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { StaffUser } from '../auth/staff-user.decorator';
import { AddTeacherDto, ImportTeachersDto, QueryTeachersDto, UpdateTeacherDto } from './staff-teachers.dto';
import { StaffTeachersService } from './staff-teachers.service';

@ApiTags('Staff / Teachers')
@ApiBearerAuth()
@UseGuards(StaffJwtGuard, StaffInstituteAdminViewOnlyGuard, StaffPermissionsGuard)
@Controller('api/staff/teachers')
export class StaffTeachersController {
  constructor(private readonly svc: StaffTeachersService) {}

  @Get()
  @RequirePermission({ resource: 'staff_members', action: 'read' })
  @ApiOperation({ summary: 'Teaching staff, with LMS sync status' })
  list(@StaffUser() actor: StaffPlatformUser, @Query() q: QueryTeachersDto) { return this.svc.list(actor, q); }

  @Post()
  @RequirePermission({ resource: 'staff_members', action: 'create' })
  @ApiOperation({ summary: 'Add a teacher with the whole teacher form; the LMS creates the login' })
  add(@StaffUser() actor: StaffPlatformUser, @Body() dto: AddTeacherDto) { return this.svc.add(actor, dto); }

  @Post('import')
  @RequirePermission({ resource: 'staff_members', action: 'create' })
  @ApiOperation({ summary: 'Add many teachers from the teacher CSV; a bad row does not stop the others' })
  import(@StaffUser() actor: StaffPlatformUser, @Body() dto: ImportTeachersDto) { return this.svc.importMany(actor, dto.records); }

  @Get(':id')
  @RequirePermission({ resource: 'staff_members', action: 'read' })
  @ApiOperation({ summary: 'One teacher with the whole form, for editing' })
  get(@StaffUser() actor: StaffPlatformUser, @Param('id', ParseIntPipe) id: number) { return this.svc.get(actor, id); }

  @Patch(':id')
  @RequirePermission({ resource: 'staff_members', action: 'update' })
  @ApiOperation({ summary: 'Edit a teacher; the change is sent to the LMS (classes and subjects stay as the LMS has them)' })
  update(@StaffUser() actor: StaffPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateTeacherDto) { return this.svc.update(actor, id, dto); }
}
