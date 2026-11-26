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
import { FrontOfficeAccessService } from '../common/front-office-access.service';
import { EnquiriesService } from './enquiries.service';
import { CreateEnquiryDto } from './dto/create-enquiry.dto';
import { UpdateEnquiryDto } from './dto/update-enquiry.dto';
import { AssignEnquiryDto } from './dto/assign-enquiry.dto';
import { ChangeEnquiryStatusDto } from './dto/change-enquiry-status.dto';
import { CreateFollowupDto } from './dto/create-followup.dto';

@ApiTags('Front Office / Enquiries')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(FrontOfficeJwtGuard, FrontOfficeInstituteAdminViewOnlyGuard, FrontOfficePermissionsGuard))
@Controller('api/front-office/enquiries')
export class EnquiriesController {
  constructor(
    private readonly enquiriesService: EnquiriesService,
    private readonly access: FrontOfficeAccessService,
  ) {}

  @Post()
  @RequirePlatformPermission('erp.front_office.enquiry.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'create' })
  @ApiOperation({ summary: 'Create an enquiry' })
  create(@Body() dto: CreateEnquiryDto, @FrontOfficeUser() user: FoActor) {
    return this.enquiriesService.create(user.institute_id, dto, user.eddva_user_id, user);
  }

  @Get()
  @RequirePlatformPermission('erp.front_office.enquiry.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'read' })
  @ApiOperation({ summary: 'List/search/filter enquiries' })
  @ApiQuery({ name: 'source', required: false })
  @ApiQuery({ name: 'category', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'assigned_to', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'created_from', required: false })
  @ApiQuery({ name: 'created_to', required: false })
  @ApiQuery({ name: 'sort', required: false, example: 'created_at:desc' })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async findAll(
    @FrontOfficeUser() user: FoActor,
    @Query('source') source?: string,
    @Query('category') category?: string,
    @Query('status') status?: string,
    @Query('assigned_to') assignedTo?: string,
    @Query('search') search?: string,
    @Query('created_from') createdFrom?: string,
    @Query('created_to') createdTo?: string,
    @Query('sort') sort?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const scope = await this.access.resolveScope(user);
    return this.enquiriesService.findAll(user.institute_id, 
      {
        source,
        category,
        status,
        assigned_to: assignedTo ? Number(assignedTo) : undefined,
        search,
        created_from: createdFrom,
        created_to: createdTo,
        sort,
        page: page ? Number(page) : undefined,
        limit: limit ? Number(limit) : undefined,
      },
      this.access.assignedScopedWhere(scope), user);
  }

  @Get('followups/upcoming')
  @RequirePlatformPermission('erp.front_office.enquiry.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'read' })
  @ApiOperation({ summary: 'Follow-ups due in the next N days (default 7)' })
  @ApiQuery({ name: 'days', required: false })
  upcomingFollowups(@FrontOfficeUser() user: FoActor, @Query('days') days?: string) {
    return this.enquiriesService.upcomingFollowups(user.institute_id, days ? Number(days) : undefined, user);
  }

  @Get('followups/overdue')
  @RequirePlatformPermission('erp.front_office.enquiry.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'read' })
  @ApiOperation({ summary: 'Follow-ups past their next_followup_date on non-closed enquiries' })
  overdueFollowups(@FrontOfficeUser() user: FoActor) {
    return this.enquiriesService.overdueFollowups(user.institute_id, user);
  }

  @Get(':id')
  @RequirePlatformPermission('erp.front_office.enquiry.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'read' })
  @ApiOperation({ summary: 'Get enquiry details' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@FrontOfficeUser() user: FoActor, @Param('id', ParseIntPipe) id: number) {
    return this.enquiriesService.findOne(user.institute_id, id, user);
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.front_office.enquiry.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'update' })
  @ApiOperation({ summary: 'Update enquiry details' })
  @ApiParam({ name: 'id', example: 1 })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateEnquiryDto, @FrontOfficeUser() user: FoActor) {
    return this.enquiriesService.update(user.institute_id, id, dto, user.eddva_user_id, user);
  }

  @Patch(':id/assign')
  @RequirePlatformPermission('erp.front_office.enquiry.assign', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'assign' })
  @ApiOperation({ summary: 'Assign/reassign an enquiry' })
  @ApiParam({ name: 'id', example: 1 })
  assign(@Param('id', ParseIntPipe) id: number, @Body() dto: AssignEnquiryDto, @FrontOfficeUser() user: FoActor) {
    return this.enquiriesService.assign(user.institute_id, id, dto, user.eddva_user_id, user);
  }

  @Patch(':id/status')
  @RequirePlatformPermission('erp.front_office.enquiry.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'update' })
  @ApiOperation({ summary: 'Change enquiry status (open → in_progress → closed)' })
  @ApiParam({ name: 'id', example: 1 })
  changeStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: ChangeEnquiryStatusDto, @FrontOfficeUser() user: FoActor) {
    return this.enquiriesService.changeStatus(user.institute_id, id, dto, user.eddva_user_id, user);
  }

  @Post(':id/followups')
  @RequirePlatformPermission('erp.front_office.enquiry.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'followup' })
  @ApiOperation({ summary: 'Create a follow-up (auto-moves an open enquiry to in_progress)' })
  @ApiParam({ name: 'id', example: 1 })
  createFollowup(@Param('id', ParseIntPipe) id: number, @Body() dto: CreateFollowupDto, @FrontOfficeUser() user: FoActor) {
    return this.enquiriesService.createFollowup(user.institute_id, id, dto, user.eddva_user_id, user);
  }

  @Get(':id/followups')
  @RequirePlatformPermission('erp.front_office.enquiry.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'read' })
  @ApiOperation({ summary: 'List follow-ups for an enquiry' })
  @ApiParam({ name: 'id', example: 1 })
  listFollowups(@FrontOfficeUser() user: FoActor, @Param('id', ParseIntPipe) id: number) {
    return this.enquiriesService.listFollowups(user.institute_id, id, user);
  }

  @Get(':id/history')
  @RequirePlatformPermission('erp.front_office.enquiry.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'read' })
  @ApiOperation({ summary: 'Get enquiry audit history' })
  @ApiParam({ name: 'id', example: 1 })
  history(@FrontOfficeUser() user: FoActor, @Param('id', ParseIntPipe) id: number) {
    return this.enquiriesService.history(user.institute_id, id, user);
  }
}
