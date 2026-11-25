import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam, ApiQuery } from '@nestjs/swagger';
import { FrontOfficeJwtGuard } from '../auth/front-office-jwt.guard';
import { FrontOfficeInstituteAdminViewOnlyGuard } from '../auth/front-office-institute-admin-view-only.guard';
import { FrontOfficePermissionsGuard } from '../auth/front-office-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { FrontOfficeUser } from '../auth/front-office-user.decorator';
import type { FoActor } from '../common/fo-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import { DepartmentsService } from './departments.service';
import { CreateDepartmentDto } from './dto/create-department.dto';
import { UpdateDepartmentDto } from './dto/update-department.dto';

@ApiTags('Front Office / Departments')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(FrontOfficeJwtGuard, FrontOfficeInstituteAdminViewOnlyGuard, FrontOfficePermissionsGuard))
@Controller('api/front-office/departments')
export class DepartmentsController {
  constructor(private readonly departmentsService: DepartmentsService) {}

  @Post()
  @RequirePlatformPermission('erp.front_office.config.manage', { scope: 'all' })
  @RequirePermission({ resource: 'departments', action: 'create' })
  @ApiOperation({ summary: 'Create a Front Office department' })
  create(@Body() dto: CreateDepartmentDto, @FrontOfficeUser() user: FoActor) {
    return this.departmentsService.create(user.institute_id, dto, user.eddva_user_id);
  }

  @Get()
  @RequirePlatformPermission('erp.front_office.employee.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'departments', action: 'read' })
  @ApiOperation({ summary: 'List/search Front Office departments' })
  @ApiQuery({ name: 'search', required: false })
  findAll(@FrontOfficeUser() user: FoActor, @Query('search') search?: string) {
    return this.departmentsService.findAll(user.institute_id, search);
  }

  @Get(':id')
  @RequirePlatformPermission('erp.front_office.employee.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'departments', action: 'read' })
  @ApiOperation({ summary: 'Get a Front Office department' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@FrontOfficeUser() user: FoActor, @Param('id', ParseIntPipe) id: number) {
    return this.departmentsService.findOne(user.institute_id, id);
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.front_office.config.manage', { scope: 'all' })
  @RequirePermission({ resource: 'departments', action: 'update' })
  @ApiOperation({ summary: 'Update a Front Office department' })
  @ApiParam({ name: 'id', example: 1 })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateDepartmentDto, @FrontOfficeUser() user: FoActor) {
    return this.departmentsService.update(user.institute_id, id, dto, user.eddva_user_id);
  }
}
