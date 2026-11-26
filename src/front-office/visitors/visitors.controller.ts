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
import { FrontOfficeAuditService } from '../common/front-office-audit.service';
import { FO_ENTITY } from '../common/front-office-entities';
import { FrontOfficeAccessService } from '../common/front-office-access.service';
import { VisitorsService } from './visitors.service';
import { CreateVisitorDto } from './dto/create-visitor.dto';
import { UpdateVisitorDto } from './dto/update-visitor.dto';

@ApiTags('Front Office / Visitors')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(FrontOfficeJwtGuard, FrontOfficeInstituteAdminViewOnlyGuard, FrontOfficePermissionsGuard))
@Controller('api/front-office/visitors')
export class VisitorsController {
  constructor(
    private readonly visitorsService: VisitorsService,
    private readonly auditService: FrontOfficeAuditService,
    private readonly access: FrontOfficeAccessService,
  ) {}

  @Post()
  @RequirePlatformPermission('erp.front_office.visitor.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  @RequirePermission({ resource: 'visitors', action: 'create' })
  @ApiOperation({ summary: 'Create a visitor master record' })
  async create(@Body() dto: CreateVisitorDto, @FrontOfficeUser() user: FoActor) {
    const canViewSensitive = await this.access.hasPermission(user, 'visitors', 'sensitive_view');
    return this.visitorsService.create(user.institute_id, dto, user.eddva_user_id, canViewSensitive, user);
  }

  @Get()
  @RequirePlatformPermission('erp.front_office.visitor.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'visitors', action: 'read' })
  @ApiOperation({ summary: 'List/search visitors by name, phone, email, or organization' })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async findAll(@FrontOfficeUser() user: FoActor, @Query('search') search?: string, @Query('page') page?: string, @Query('limit') limit?: string) {
    const canViewSensitive = await this.access.hasPermission(user, 'visitors', 'sensitive_view');
    return this.visitorsService.findAll(user.institute_id, 
      { search, page: page ? Number(page) : undefined, limit: limit ? Number(limit) : undefined },
      canViewSensitive,
      user.eddva_user_id,
      user,
    );
  }

  @Get(':id')
  @RequirePlatformPermission('erp.front_office.visitor.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'visitors', action: 'read' })
  @ApiOperation({ summary: 'Get a visitor master record' })
  @ApiParam({ name: 'id', example: 1 })
  async findOne(@Param('id', ParseIntPipe) id: number, @FrontOfficeUser() user: FoActor) {
    const canViewSensitive = await this.access.hasPermission(user, 'visitors', 'sensitive_view');
    return this.visitorsService.findOne(user.institute_id, id, canViewSensitive, user.eddva_user_id, user);
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.front_office.visitor.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'visitors', action: 'update' })
  @ApiOperation({ summary: 'Update a visitor master record' })
  @ApiParam({ name: 'id', example: 1 })
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateVisitorDto, @FrontOfficeUser() user: FoActor) {
    const canViewSensitive = await this.access.hasPermission(user, 'visitors', 'sensitive_view');
    return this.visitorsService.update(user.institute_id, id, dto, user.eddva_user_id, canViewSensitive, user);
  }

  @Get(':id/visits')
  @RequirePlatformPermission('erp.front_office.visitor.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'visitors', action: 'read' })
  @ApiOperation({ summary: 'Get a visitor visit (visitor_log) history' })
  @ApiParam({ name: 'id', example: 1 })
  getVisits(@FrontOfficeUser() user: FoActor, @Param('id', ParseIntPipe) id: number) {
    return this.visitorsService.getVisits(user.institute_id, id, user);
  }

  @Get(':id/appointments')
  @RequirePlatformPermission('erp.front_office.visitor.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'visitors', action: 'read' })
  @ApiOperation({ summary: 'Get a visitor appointment history' })
  @ApiParam({ name: 'id', example: 1 })
  getAppointmentHistory(@FrontOfficeUser() user: FoActor, @Param('id', ParseIntPipe) id: number) {
    return this.visitorsService.getAppointmentHistory(user.institute_id, id, user);
  }

  @Get(':id/audit')
  @RequirePermission({ resource: 'visitors', action: 'read' })
  @ApiOperation({ summary: 'Get audit trail for a visitor record' })
  @ApiParam({ name: 'id', example: 1 })
  getAudit(@Param('id', ParseIntPipe) id: number) {
    return this.auditService.getLogsForEntity(FO_ENTITY.VISITOR, String(id));
  }
}
