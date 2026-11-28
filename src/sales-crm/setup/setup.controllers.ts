import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CrmJwtGuard } from '../auth/crm-jwt.guard';
import { CrmPermissionsGuard } from '../auth/crm-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { CrmUser } from '../auth/crm-user.decorator';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { CALL_OUTCOMES, omit } from '../common/crm-logic';
import {
  BranchDto,
  CrmSetupService,
  NamedDto,
  ReorderStagesDto,
  StageDto,
  UpdateBranchDto,
  UpdateNamedDto,
  UpdateSettingsDto,
  UpdateStageDto,
} from './setup.service';
import {
  CreateTeamMemberDto,
  CrmTargetsService,
  CrmTeamService,
  SetLoginActiveDto,
  TargetQueryDto,
  TransferDto,
  UpdateTeamProfileDto,
  UpsertTargetDto,
} from './team.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

const guards = [CrmJwtGuard, CrmPermissionsGuard];

@ApiTags('Sales CRM / Lookups')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(...guards))
@Controller('api/sales-crm/lookups')
export class LookupsController {
  constructor(
    private readonly setup: CrmSetupService,
    private readonly team: CrmTeamService,
  ) {}

  @Get()
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @RequirePlatformPermission('erp.sales.lookup.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Everything a form needs in one call: stages, sources, categories, branches, people, enums',
  })
  async all(@CrmUser() u: CrmPlatformUser) {
    const [stages, sources, categories, branches, people] = await Promise.all([
      this.setup.listStages(u.institute_id, false),
      this.setup.listSources(u.institute_id),
      this.setup.listCategories(u.institute_id),
      this.setup.listBranches(u),
      this.team.assignable(u),
    ]);
    return {
      stages: stages.map((s) => omit(s, 'lead_count')),
      sources: sources
        .filter((s) => s.is_active)
        .map((s) => omit(s, 'lead_count')),
      categories: categories
        .filter((c) => c.is_active)
        .map((c) => omit(c, 'lead_count')),
      branches: branches
        .filter((b) => b.is_active)
        .map((b) => ({ branch_id: b.branch_id, name: b.name, code: b.code })),
      people,
      priorities: ['low', 'medium', 'high', 'urgent'],
      activity_types: [
        'call',
        'meeting',
        'visit',
        'email',
        'whatsapp',
        'sms',
        'demo',
        'note',
        'other',
      ],
      task_types: ['follow_up', 'call', 'meeting', 'reminder', 'demo', 'other'],
      call_outcomes: CALL_OUTCOMES,
    };
  }
}

@ApiTags('Sales CRM / Settings')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(...guards))
@Controller('api/sales-crm/settings')
export class SettingsController {
  constructor(private readonly svc: CrmSetupService) {}

  @Get()
  @RequirePermission({ resource: 'settings', action: 'read' })
  @RequirePlatformPermission('erp.sales.lookup.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'CRM settings: numbering, duplicate rule, reminder default, escalation timings',
  })
  get(@CrmUser() u: CrmPlatformUser) {
    return this.svc.getSettings(u.institute_id);
  }

  @Patch()
  @RequirePermission({ resource: 'settings', action: 'update' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  @ApiOperation({ summary: 'Update CRM settings' })
  update(@CrmUser() u: CrmPlatformUser, @Body() dto: UpdateSettingsDto) {
    return this.svc.updateSettings(u, dto);
  }
}

@ApiTags('Sales CRM / Branches')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(...guards))
@Controller('api/sales-crm/branches')
export class BranchesController {
  constructor(private readonly svc: CrmSetupService) {}

  @Get()
  @RequirePermission({ resource: 'branches', action: 'read' })
  @RequirePlatformPermission('erp.sales.lookup.view', { scope: 'branch', anyBranch: true })
  list(@CrmUser() u: CrmPlatformUser) {
    return this.svc.listBranches(u);
  }

  @Post()
  @RequirePermission({ resource: 'branches', action: 'create' })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: BranchDto) {
    return this.svc.createBranch(u, dto);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'branches', action: 'update' })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBranchDto,
  ) {
    return this.svc.updateBranch(u, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'branches', action: 'delete' })
  remove(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteBranch(u, id);
  }
}

@ApiTags('Sales CRM / Lead sources')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(...guards))
@Controller('api/sales-crm/lead-sources')
export class LeadSourcesController {
  constructor(private readonly svc: CrmSetupService) {}

  @Get()
  @RequirePermission({ resource: 'lead_sources', action: 'read' })
  @RequirePlatformPermission('erp.sales.lookup.view', { scope: 'branch', anyBranch: true })
  list(@CrmUser() u: CrmPlatformUser) {
    return this.svc.listSources(u.institute_id);
  }

  @Post()
  @RequirePermission({ resource: 'lead_sources', action: 'create' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: NamedDto) {
    return this.svc.createSource(u, dto);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'lead_sources', action: 'update' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateNamedDto,
  ) {
    return this.svc.updateSource(u, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'lead_sources', action: 'delete' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  remove(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteSource(u, id);
  }
}

@ApiTags('Sales CRM / Lead categories')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(...guards))
@Controller('api/sales-crm/lead-categories')
export class LeadCategoriesController {
  constructor(private readonly svc: CrmSetupService) {}

  @Get()
  @RequirePermission({ resource: 'lead_categories', action: 'read' })
  @RequirePlatformPermission('erp.sales.lookup.view', { scope: 'branch', anyBranch: true })
  list(@CrmUser() u: CrmPlatformUser) {
    return this.svc.listCategories(u.institute_id);
  }

  @Post()
  @RequirePermission({ resource: 'lead_categories', action: 'create' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: NamedDto) {
    return this.svc.createCategory(u, dto);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'lead_categories', action: 'update' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateNamedDto,
  ) {
    return this.svc.updateCategory(u, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'lead_categories', action: 'delete' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  remove(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteCategory(u, id);
  }
}

@ApiTags('Sales CRM / Pipeline')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(...guards))
@Controller('api/sales-crm/pipeline/stages')
export class PipelineController {
  constructor(private readonly svc: CrmSetupService) {}

  @Get()
  @RequirePermission({ resource: 'pipeline_stages', action: 'read' })
  @RequirePlatformPermission('erp.sales.lookup.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Pipeline stages in order, with how many leads each holds',
  })
  list(@CrmUser() u: CrmPlatformUser) {
    return this.svc.listStages(u.institute_id);
  }

  @Post()
  @RequirePermission({ resource: 'pipeline_stages', action: 'create' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  @ApiOperation({ summary: 'Add a stage (kind: open / won / lost)' })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: StageDto) {
    return this.svc.createStage(u, dto);
  }

  @Put('order')
  @RequirePermission({ resource: 'pipeline_stages', action: 'update' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  @ApiOperation({
    summary: 'Re-order the pipeline (send every stage id in the new order)',
  })
  reorder(@CrmUser() u: CrmPlatformUser, @Body() dto: ReorderStagesDto) {
    return this.svc.reorderStages(u, dto);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'pipeline_stages', action: 'update' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateStageDto,
  ) {
    return this.svc.updateStage(u, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'pipeline_stages', action: 'delete' })
  @RequirePlatformPermission('erp.sales.lookup.manage', { scope: 'all' })
  remove(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteStage(u, id);
  }
}

@ApiTags('Sales CRM / Team')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(...guards))
@Controller('api/sales-crm/team')
export class TeamController {
  constructor(private readonly svc: CrmTeamService) {}

  @Get()
  @RequirePermission({ resource: 'team', action: 'read' })
  @RequirePlatformPermission('erp.sales.team.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Salespeople with branch, manager, plan and workload (inactive hidden unless include_inactive=true)',
  })
  list(@CrmUser() u: CrmPlatformUser, @Query('include_inactive') inc?: string) {
    return this.svc.list(u, { include_inactive: inc === 'true' });
  }

  @Get('assignable')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @RequirePlatformPermission('erp.sales.team.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'People the caller can assign leads and tasks to' })
  assignable(@CrmUser() u: CrmPlatformUser) {
    return this.svc.assignable(u);
  }

  @Post()
  @RequirePermission({ resource: 'team', action: 'manage' })
  @RequirePlatformPermission('erp.sales.team.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Create a salesperson: sign-in account plus sales profile (Institute Admin only)',
  })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: CreateTeamMemberDto) {
    return this.svc.create(u, dto);
  }

  @Patch(':userId')
  @RequirePermission({ resource: 'team', action: 'manage' })
  @RequirePlatformPermission('erp.sales.team.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Edit a salesperson’s profile: branch, manager, commission plan, active flag',
  })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('userId') userId: string,
    @Body() dto: UpdateTeamProfileDto,
  ) {
    return this.svc.updateProfile(u, userId, dto);
  }

  @Patch(':userId/login')
  @RequirePermission({ resource: 'team', action: 'manage' })
  @RequirePlatformPermission('erp.sales.team.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Enable or disable a salesperson’s sign-in (Institute Admin only)',
  })
  login(
    @CrmUser() u: CrmPlatformUser,
    @Param('userId') userId: string,
    @Body() dto: SetLoginActiveDto,
  ) {
    return this.svc.setLoginActive(u, userId, dto.is_active);
  }

  @Post(':userId/transfer')
  @RequirePermission({ resource: 'leads', action: 'assign' })
  @RequirePlatformPermission('erp.sales.lead.assign', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Hand all open leads and pending tasks of this salesperson to another',
  })
  transfer(
    @CrmUser() u: CrmPlatformUser,
    @Param('userId') userId: string,
    @Body() dto: TransferDto,
  ) {
    return this.svc.transfer(u, userId, dto);
  }
}

@ApiTags('Sales CRM / Targets')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(...guards))
@Controller('api/sales-crm/targets')
export class TargetsController {
  constructor(private readonly svc: CrmTargetsService) {}

  @Get()
  @RequirePermission({ resource: 'targets', action: 'read' })
  @RequirePlatformPermission('erp.sales.target.view', { scope: 'branch', anyBranch: true })
  list(@CrmUser() u: CrmPlatformUser, @Query() q: TargetQueryDto) {
    return this.svc.list(u, q);
  }

  @Put()
  @RequirePermission({ resource: 'targets', action: 'manage' })
  @RequirePlatformPermission('erp.sales.target.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Set (or change) a monthly or yearly target for a salesperson',
  })
  upsert(@CrmUser() u: CrmPlatformUser, @Body() dto: UpsertTargetDto) {
    return this.svc.upsert(u, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'targets', action: 'manage' })
  @RequirePlatformPermission('erp.sales.target.manage', { scope: 'branch', anyBranch: true })
  remove(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.remove(u, id);
  }
}
