import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CrmJwtGuard } from '../auth/crm-jwt.guard';
import { CrmPermissionsGuard } from '../auth/crm-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { CrmUser } from '../auth/crm-user.decorator';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import {
  ActivityQueryDto,
  CreateActivityDto,
  CrmActivitiesService,
  DailyQueryDto,
  UpdateActivityDto,
} from './activities.service';
import {
  CancelTaskDto,
  CompleteTaskDto,
  CreateTaskDto,
  CrmTasksService,
  ReassignTaskDto,
  RescheduleTaskDto,
  TaskQueryDto,
  TaskSummaryQueryDto,
  UpdateTaskDto,
} from './tasks.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

@ApiTags('Sales CRM / Activities')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(CrmJwtGuard, CrmPermissionsGuard))
@Controller('api/sales-crm/activities')
export class ActivitiesController {
  constructor(private readonly svc: CrmActivitiesService) {}

  @Get()
  @RequirePermission({ resource: 'activities', action: 'read' })
  @RequirePlatformPermission('erp.sales.activity.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'List logged calls, meetings, visits, e-mails and notes',
  })
  list(@CrmUser() u: CrmPlatformUser, @Query() q: ActivityQueryDto) {
    return this.svc.list(u, q);
  }

  @Get('daily')
  @RequirePermission({ resource: 'activities', action: 'read' })
  @RequirePlatformPermission('erp.sales.activity.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      "A day's activity: counts by type, call minutes, leads touched, follow-ups done",
  })
  daily(@CrmUser() u: CrmPlatformUser, @Query() q: DailyQueryDto) {
    return this.svc.daily(u, q);
  }

  @Post()
  @RequirePermission({ resource: 'activities', action: 'create' })
  @RequirePlatformPermission('erp.sales.activity.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Log a call / meeting / visit / e-mail / note (optionally scheduling the next follow-up)',
  })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: CreateActivityDto) {
    return this.svc.create(u, dto);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'activities', action: 'update' })
  @RequirePlatformPermission('erp.sales.activity.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Correct a logged activity' })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateActivityDto,
  ) {
    return this.svc.update(u, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'activities', action: 'delete' })
  @RequirePlatformPermission('erp.sales.activity.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Delete a logged activity' })
  remove(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.remove(u, id);
  }
}

@ApiTags('Sales CRM / Tasks & Follow-ups')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(CrmJwtGuard, CrmPermissionsGuard))
@Controller('api/sales-crm/tasks')
export class TasksController {
  constructor(private readonly svc: CrmTasksService) {}

  @Get()
  @RequirePermission({ resource: 'tasks', action: 'read' })
  @RequirePlatformPermission('erp.sales.task.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'List follow-ups, calls and meetings (bucket: overdue / today / upcoming / completed / escalated)',
  })
  list(@CrmUser() u: CrmPlatformUser, @Query() q: TaskQueryDto) {
    return this.svc.list(u, q);
  }

  @Get('summary')
  @RequirePermission({ resource: 'tasks', action: 'read' })
  @RequirePlatformPermission('erp.sales.task.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Pending-activity counters: overdue, due today, upcoming, escalated',
  })
  summary(@CrmUser() u: CrmPlatformUser, @Query() q: TaskSummaryQueryDto) {
    return this.svc.summary(u, q);
  }

  @Post()
  @RequirePermission({ resource: 'tasks', action: 'create' })
  @RequirePlatformPermission('erp.sales.task.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Schedule a follow-up, reminder, call, demo or meeting',
  })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: CreateTaskDto) {
    return this.svc.create(u, dto);
  }

  @Post('sweep')
  @RequirePermission({ resource: 'tasks', action: 'assign' })
  @RequirePlatformPermission('erp.sales.task.sweep', { scope: 'all' })
  @ApiOperation({
    summary:
      'Run the reminder and escalation sweeps for this institute now (they also run on a schedule)',
  })
  async sweep(@CrmUser() u: CrmPlatformUser) {
    const reminders = await this.svc.processReminders(
      new Date(),
      u.institute_id,
    );
    const escalations = await this.svc.processEscalations(
      new Date(),
      u.institute_id,
    );
    return { reminders, escalations };
  }

  @Get(':id')
  @RequirePermission({ resource: 'tasks', action: 'read' })
  @RequirePlatformPermission('erp.sales.task.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Task detail' })
  get(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.get(u, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'tasks', action: 'update' })
  @RequirePlatformPermission('erp.sales.task.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Edit title, notes, priority or reminder of a pending task',
  })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateTaskDto,
  ) {
    return this.svc.update(u, id, dto);
  }

  @Patch(':id/reschedule')
  @RequirePermission({ resource: 'tasks', action: 'update' })
  @RequirePlatformPermission('erp.sales.task.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Move a pending task to a new time (resets its reminder and escalation clock)',
  })
  reschedule(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RescheduleTaskDto,
  ) {
    return this.svc.reschedule(u, id, dto);
  }

  @Patch(':id/assign')
  @RequirePermission({ resource: 'tasks', action: 'assign' })
  @RequirePlatformPermission('erp.sales.task.assign', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Hand a pending task to another salesperson' })
  reassign(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReassignTaskDto,
  ) {
    return this.svc.reassign(u, id, dto);
  }

  @Post(':id/complete')
  @RequirePermission({ resource: 'tasks', action: 'complete' })
  @RequirePlatformPermission('erp.sales.task.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Complete a task, log the activity and optionally schedule the next one',
  })
  complete(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CompleteTaskDto,
  ) {
    return this.svc.complete(u, id, dto);
  }

  @Post(':id/cancel')
  @RequirePermission({ resource: 'tasks', action: 'update' })
  @RequirePlatformPermission('erp.sales.task.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Cancel a pending task' })
  cancel(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CancelTaskDto,
  ) {
    return this.svc.cancel(u, id, dto);
  }

  @Post(':id/escalate')
  @RequirePermission({ resource: 'tasks', action: 'assign' })
  @RequirePlatformPermission('erp.sales.task.assign', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Escalate an overdue task one level up (manager, then administrators)',
  })
  escalate(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.escalate(u, id);
  }
}
