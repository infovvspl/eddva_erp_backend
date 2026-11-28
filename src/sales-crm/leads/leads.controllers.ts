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
  AssignLeadDto,
  BoardQueryDto,
  BulkAssignDto,
  ConvertLeadDto,
  CreateLeadDto,
  CrmLeadsService,
  DuplicateCheckQueryDto,
  HistoryQueryDto,
  HoldDto,
  ImportLeadsDto,
  LeadQueryDto,
  LoseLeadDto,
  MergeLeadsDto,
  MoveStageDto,
  ReopenLeadDto,
  UpdateLeadDto,
} from './leads.service';
import {
  ContactDto,
  ContactQueryDto,
  CreateCustomerDto,
  CrmContactsService,
  CrmCustomersService,
  CustomerQueryDto,
  InteractionsQueryDto,
  UpdateContactDto,
  UpdateCustomerDto,
} from './customers.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

@ApiTags('Sales CRM / Leads')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(CrmJwtGuard, CrmPermissionsGuard))
@Controller('api/sales-crm/leads')
export class LeadsController {
  constructor(private readonly svc: CrmLeadsService) {}

  @Get()
  @RequirePermission({ resource: 'leads', action: 'read' })
  @RequirePlatformPermission('erp.sales.lead.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'List leads (filters: stage, status, priority, source, owner, follow-up, stale…)',
  })
  list(@CrmUser() u: CrmPlatformUser, @Query() q: LeadQueryDto) {
    return this.svc.list(u, q);
  }

  @Get('board')
  @RequirePermission({ resource: 'leads', action: 'read' })
  @RequirePlatformPermission('erp.sales.lead.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Pipeline board: every active stage with its count, value and top leads',
  })
  board(@CrmUser() u: CrmPlatformUser, @Query() q: BoardQueryDto) {
    return this.svc.board(u, q);
  }

  @Get('duplicates/check')
  @RequirePermission({ resource: 'leads', action: 'read' })
  @RequirePlatformPermission('erp.sales.lead.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Check a phone number / e-mail against existing leads and customers',
  })
  check(@CrmUser() u: CrmPlatformUser, @Query() q: DuplicateCheckQueryDto) {
    return this.svc.checkDuplicates(u, q);
  }

  @Get('duplicates/groups')
  @RequirePermission({ resource: 'leads', action: 'read' })
  @RequirePlatformPermission('erp.sales.lead.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Groups of existing leads that share a phone number or e-mail (merge worklist)',
  })
  groups(@CrmUser() u: CrmPlatformUser) {
    return this.svc.duplicateGroups(u);
  }

  @Post()
  @RequirePermission({ resource: 'leads', action: 'create' })
  @RequirePlatformPermission('erp.sales.lead.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Create a lead (409 DUPLICATE_LEAD unless allow_duplicate is true)',
  })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: CreateLeadDto) {
    return this.svc.create(u, dto);
  }

  @Post('import')
  @RequirePermission({ resource: 'leads', action: 'import' })
  @RequirePlatformPermission('erp.sales.lead.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Import up to 500 leads from parsed CSV rows' })
  importRows(@CrmUser() u: CrmPlatformUser, @Body() dto: ImportLeadsDto) {
    return this.svc.importRows(u, dto);
  }

  @Post('bulk-assign')
  @RequirePermission({ resource: 'leads', action: 'assign' })
  @RequirePlatformPermission('erp.sales.lead.assign', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Assign many leads to one salesperson' })
  bulkAssign(@CrmUser() u: CrmPlatformUser, @Body() dto: BulkAssignDto) {
    return this.svc.bulkAssign(u, dto);
  }

  @Get(':id')
  @RequirePermission({ resource: 'leads', action: 'read' })
  @RequirePlatformPermission('erp.sales.lead.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Lead detail: contacts, open follow-ups, sales, activity counts',
  })
  get(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.get(u, id);
  }

  @Get(':id/history')
  @RequirePermission({ resource: 'leads', action: 'read' })
  @RequirePlatformPermission('erp.sales.lead.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Audit-style history of the lead (assignments, stage changes, edits…)',
  })
  history(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Query() q: HistoryQueryDto,
  ) {
    return this.svc.history(u, id, q);
  }

  @Get(':id/timeline')
  @RequirePermission({ resource: 'leads', action: 'read' })
  @RequirePlatformPermission('erp.sales.lead.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Combined timeline of history, activities and follow-ups',
  })
  timeline(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Query() q: HistoryQueryDto,
  ) {
    return this.svc.timeline(u, id, q);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'leads', action: 'update' })
  @RequirePlatformPermission('erp.sales.lead.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Edit lead details, priority, source, category…' })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateLeadDto,
  ) {
    return this.svc.update(u, id, dto);
  }

  @Patch(':id/assign')
  @RequirePermission({ resource: 'leads', action: 'assign' })
  @RequirePlatformPermission('erp.sales.lead.assign', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Assign, reassign or unassign a lead' })
  assign(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AssignLeadDto,
  ) {
    return this.svc.assign(u, id, dto);
  }

  @Patch(':id/stage')
  @RequirePermission({ resource: 'leads', action: 'update' })
  @RequirePlatformPermission('erp.sales.lead.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Move the lead to another pipeline stage (won / lost stages run convert / lose)',
  })
  stage(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MoveStageDto,
  ) {
    return this.svc.moveStage(u, id, dto);
  }

  @Patch(':id/status')
  @RequirePermission({ resource: 'leads', action: 'update' })
  @RequirePlatformPermission('erp.sales.lead.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Put an open lead on hold, or resume it' })
  status(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: HoldDto,
  ) {
    return this.svc.setHold(u, id, dto);
  }

  @Post(':id/convert')
  @RequirePermission({ resource: 'leads', action: 'convert' })
  @RequirePlatformPermission('erp.sales.lead.convert', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Convert the lead: create / link the customer and book the sale',
  })
  convert(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ConvertLeadDto,
  ) {
    return this.svc.convert(u, id, dto);
  }

  @Post(':id/lose')
  @RequirePermission({ resource: 'leads', action: 'update' })
  @RequirePlatformPermission('erp.sales.lead.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Close the lead as lost (reason required); cancels its pending follow-ups',
  })
  lose(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: LoseLeadDto,
  ) {
    return this.svc.lose(u, id, dto);
  }

  @Post(':id/reopen')
  @RequirePermission({ resource: 'leads', action: 'reopen' })
  @RequirePlatformPermission('erp.sales.lead.reopen', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Reopen a lost lead, or a won lead whose sales were cancelled',
  })
  reopen(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReopenLeadDto,
  ) {
    return this.svc.reopen(u, id, dto);
  }

  @Post(':id/merge')
  @RequirePermission({ resource: 'leads', action: 'merge' })
  @RequirePlatformPermission('erp.sales.lead.merge', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Merge duplicate leads into this one' })
  merge(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: MergeLeadsDto,
  ) {
    return this.svc.merge(u, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'leads', action: 'delete' })
  @RequirePlatformPermission('erp.sales.lead.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Archive a lead (it stays in reports and history)' })
  archive(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.archive(u, id, true);
  }

  @Post(':id/restore')
  @RequirePermission({ resource: 'leads', action: 'delete' })
  @RequirePlatformPermission('erp.sales.lead.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Restore an archived lead' })
  restore(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.archive(u, id, false);
  }
}

@ApiTags('Sales CRM / Customers')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(CrmJwtGuard, CrmPermissionsGuard))
@Controller('api/sales-crm/customers')
export class CustomersController {
  constructor(private readonly svc: CrmCustomersService) {}

  @Get()
  @RequirePermission({ resource: 'customers', action: 'read' })
  @RequirePlatformPermission('erp.sales.customer.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'List customers with their sales totals' })
  list(@CrmUser() u: CrmPlatformUser, @Query() q: CustomerQueryDto) {
    return this.svc.list(u, q);
  }

  @Post()
  @RequirePermission({ resource: 'customers', action: 'create' })
  @RequirePlatformPermission('erp.sales.customer.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Add a customer directly (leads convert into customers automatically)',
  })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: CreateCustomerDto) {
    return this.svc.create(u, dto);
  }

  @Get(':id')
  @RequirePermission({ resource: 'customers', action: 'read' })
  @RequirePlatformPermission('erp.sales.customer.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Customer profile: contacts, leads, sales and outstanding balance',
  })
  get(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.get(u, id);
  }

  @Get(':id/interactions')
  @RequirePermission({ resource: 'customers', action: 'read' })
  @RequirePlatformPermission('erp.sales.customer.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Customer interaction history across every lead, call, meeting and follow-up',
  })
  interactions(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Query() q: InteractionsQueryDto,
  ) {
    return this.svc.interactions(u, id, q);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'customers', action: 'update' })
  @RequirePlatformPermission('erp.sales.customer.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Edit a customer' })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCustomerDto,
  ) {
    return this.svc.update(u, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'customers', action: 'delete' })
  @RequirePlatformPermission('erp.sales.customer.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Archive a customer' })
  archive(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.archive(u, id, true);
  }

  @Post(':id/restore')
  @RequirePermission({ resource: 'customers', action: 'delete' })
  @RequirePlatformPermission('erp.sales.customer.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Restore an archived customer' })
  restore(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.archive(u, id, false);
  }
}

@ApiTags('Sales CRM / Contacts')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(CrmJwtGuard, CrmPermissionsGuard))
@Controller('api/sales-crm/contacts')
export class ContactsController {
  constructor(private readonly svc: CrmContactsService) {}

  @Get()
  @RequirePermission({ resource: 'contacts', action: 'read' })
  @RequirePlatformPermission('erp.sales.contact.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Contacts of a lead (lead_id) or a customer (customer_id)',
  })
  list(@CrmUser() u: CrmPlatformUser, @Query() q: ContactQueryDto) {
    return this.svc.list(u, q);
  }

  @Post()
  @RequirePermission({ resource: 'contacts', action: 'create' })
  @RequirePlatformPermission('erp.sales.contact.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Add a contact person to a lead or customer' })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: ContactDto) {
    return this.svc.create(u, dto);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'contacts', action: 'update' })
  @RequirePlatformPermission('erp.sales.contact.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Edit a contact (or make it the primary one)' })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateContactDto,
  ) {
    return this.svc.update(u, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'contacts', action: 'delete' })
  @RequirePlatformPermission('erp.sales.contact.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Remove a contact' })
  remove(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.remove(u, id);
  }
}
