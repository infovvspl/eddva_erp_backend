import { BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AdmissionJwtGuard } from '../auth/admission-jwt.guard';
import { AdmissionInstituteAdminViewOnlyGuard } from '../auth/admission-institute-admin-view-only.guard';
import { AdmissionPermissionsGuard } from '../auth/admission-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AdmissionUser } from '../auth/admission-user.decorator';
import type { AdmissionPlatformUser } from '../auth/admission-auth.service';
import { AdmissionAccessService } from '../common/admission-access.service';
import { FeeLedgerService } from './ledger/fee-ledger.service';
import { FeePaymentsService } from './payments/fee-payments.service';
import { FeeConcessionsService } from './concessions/fee-concessions.service';
import { FeeRefundsService } from './refunds/fee-refunds.service';
import { FeeDashboardService } from './dashboard/fee-dashboard.service';
import { FEE_REPORT_KEYS, FeeReportsService } from './reports/fee-reports.service';
import { FeeRemindersService } from './scheduler/fee-reminders.service';
import { ParentAccountsService } from './parent/parent-accounts.service';
import {
  AdjustChargeDto,
  ApproveRefundDto,
  CancelChargeDto,
  CollectFeeDto,
  CreateChargeDto,
  CreateConcessionDto,
  CreateRefundDto,
  DecisionDto,
  FeeReportQueryDto,
  GenerateFeesDto,
  QueryConcessionDto,
  QueryFeePaymentDto,
  QueryFeeStudentsDto,
  QueryLedgerDto,
  QueryRefundDto,
  WaiveLateFeeDto,
} from './dto/ledger.dto';
import {
  CreateParentAccountDto,
  LinkParentStudentDto,
  QueryParentAccountDto,
  UpdateParentAccountDto,
} from './dto/parent.dto';

const GUARDS = [AdmissionJwtGuard, AdmissionInstituteAdminViewOnlyGuard, AdmissionPermissionsGuard] as const;

// ── Ledger & dashboard ───────────────────────────────────────────────────────

@ApiTags('Admission / Student Fee Ledger')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/student-fees')
export class FeeLedgerController {
  constructor(
    private readonly svc: FeeLedgerService,
    private readonly dashboard: FeeDashboardService,
    private readonly reminders: FeeRemindersService,
  ) {}

  @Get('dashboard')
  @RequirePermission({ resource: 'student_fees', action: 'read' })
  @ApiOperation({ summary: 'Fee dashboard: payable, collected, pending, overdue, today / this month, trend' })
  summary(@AdmissionUser() user: AdmissionPlatformUser, @Query('session_id') sessionId?: string) {
    return this.dashboard.summary(user.institute_id, sessionId ? Number(sessionId) || undefined : undefined);
  }

  @Get('students')
  @RequirePermission({ resource: 'student_fees', action: 'read' })
  @ApiOperation({ summary: 'Enrolled students with payable / paid / due / overdue (filter by year, class, branch, status)' })
  students(@AdmissionUser() user: AdmissionPlatformUser, @Query() q: QueryFeeStudentsDto) {
    return this.svc.listStudents(user.institute_id, q);
  }

  @Get('students/:confirmationId/ledger')
  @RequirePermission({ resource: 'student_fees', action: 'read' })
  @ApiOperation({ summary: 'One student: every charge with its adjustments, payments, refunds and concessions' })
  @ApiParam({ name: 'confirmationId', example: 1 })
  ledger(
    @AdmissionUser() user: AdmissionPlatformUser,
    @Param('confirmationId', ParseIntPipe) confirmationId: number,
    @Query() q: QueryLedgerDto,
  ) {
    return this.svc.getLedger(user.institute_id, confirmationId, q.session_id);
  }

  @Post('generate')
  @RequirePermission({ resource: 'student_fees', action: 'generate' })
  @ApiOperation({ summary: 'Raise fees for an academic year from the fee structures (idempotent; dry_run to preview)' })
  generate(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: GenerateFeesDto) {
    return this.svc.generate(user, dto);
  }

  @Post('charges')
  @RequirePermission({ resource: 'student_fees', action: 'generate' })
  @ApiOperation({ summary: 'Raise a one-off charge for a student (e.g. an exam or activity fee)' })
  createCharge(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: CreateChargeDto) {
    return this.svc.createCharge(user, dto);
  }

  @Post('charges/:id/cancel')
  @RequirePermission({ resource: 'student_fees', action: 'adjust' })
  @ApiOperation({ summary: 'Cancel a charge that has no payments against it' })
  @ApiParam({ name: 'id', example: 1 })
  cancel(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: CancelChargeDto) {
    return this.svc.cancelCharge(user, id, dto);
  }

  @Post('charges/:id/waive-late-fee')
  @RequirePermission({ resource: 'student_fees', action: 'adjust' })
  @ApiOperation({ summary: 'Waive the late fee on a charge and stop it accruing again' })
  @ApiParam({ name: 'id', example: 1 })
  waive(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: WaiveLateFeeDto) {
    return this.svc.waiveLateFee(user, id, dto);
  }

  @Post('adjustments')
  @RequirePermission({ resource: 'student_fees', action: 'adjust' })
  @ApiOperation({ summary: 'Raise (debit) or lower (credit) what is owed on a charge, with a reason' })
  adjust(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: AdjustChargeDto) {
    return this.svc.adjust(user, dto);
  }

  @Post('late-fees/run')
  @RequirePermission({ resource: 'student_fees', action: 'generate' })
  @ApiOperation({ summary: 'Run the late-fee sweep now (it also runs daily)' })
  runLateFees() {
    return this.svc.runLateFeeSweep();
  }

  @Post('reminders/run')
  @RequirePermission({ resource: 'student_fees', action: 'generate' })
  @ApiOperation({ summary: 'Send today\'s due-date and overdue reminders now (they also go out daily)' })
  runReminders() {
    return this.reminders.run();
  }
}

// ── Payments / receipts ──────────────────────────────────────────────────────

@ApiTags('Admission / Fee Collection')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/student-fees/payments')
export class FeePaymentsController {
  constructor(private readonly svc: FeePaymentsService) {}

  @Post()
  @RequirePermission({ resource: 'fee_collection', action: 'collect' })
  @ApiOperation({
    summary:
      'Collect a fee (cash, UPI, cards, net banking, cheque, bank transfer). Applies to chosen installments or the oldest dues; partial payments allowed; issues the receipt. Supports idempotency_key',
  })
  collect(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: CollectFeeDto) {
    return this.svc.record(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'fee_collection', action: 'read' })
  @ApiOperation({ summary: 'Payment history (search by receipt, reference, student; filter by date, mode, class, branch)' })
  findAll(@AdmissionUser() user: AdmissionPlatformUser, @Query() q: QueryFeePaymentDto) {
    return this.svc.findAll(user.institute_id, q);
  }

  @Get(':id')
  @RequirePermission({ resource: 'fee_collection', action: 'read' })
  @ApiOperation({ summary: 'Receipt' })
  @ApiParam({ name: 'id', example: 1 })
  receipt(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.getReceipt(user.institute_id, id);
  }

  @Get(':id/receipt.pdf')
  @RequirePermission({ resource: 'fee_collection', action: 'read' })
  @ApiOperation({ summary: 'Receipt as a PDF' })
  @ApiParam({ name: 'id', example: 1 })
  async receiptPdf(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const { filename, buffer } = await this.svc.receiptPdf(user.institute_id, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }
}

// ── Concessions & scholarships ───────────────────────────────────────────────

@ApiTags('Admission / Concessions & Scholarships')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/student-fees/concessions')
export class FeeConcessionsController {
  constructor(private readonly svc: FeeConcessionsService) {}

  @Post()
  @RequirePermission({ resource: 'fee_concessions', action: 'request' })
  @ApiOperation({ summary: 'Request a concession or scholarship (applied once approved)' })
  request(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: CreateConcessionDto) {
    return this.svc.request(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'fee_concessions', action: 'read' })
  findAll(@AdmissionUser() user: AdmissionPlatformUser, @Query() q: QueryConcessionDto) {
    return this.svc.findAll(user.institute_id, q);
  }

  @Get(':id')
  @RequirePermission({ resource: 'fee_concessions', action: 'read' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(user.institute_id, id);
  }

  @Post(':id/approve')
  @RequirePermission({ resource: 'fee_concessions', action: 'approve' })
  @ApiOperation({ summary: 'Approve — takes the discount off the student\'s fees. The requester cannot approve their own request unless an institute admin' })
  @ApiParam({ name: 'id', example: 1 })
  approve(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: DecisionDto) {
    return this.svc.approve(user, id, dto);
  }

  @Post(':id/reject')
  @RequirePermission({ resource: 'fee_concessions', action: 'approve' })
  @ApiParam({ name: 'id', example: 1 })
  reject(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: DecisionDto) {
    return this.svc.reject(user, id, dto);
  }

  @Post(':id/revoke')
  @RequirePermission({ resource: 'fee_concessions', action: 'approve' })
  @ApiOperation({ summary: 'Take back an approved concession — the discount is removed from the fees' })
  @ApiParam({ name: 'id', example: 1 })
  revoke(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: DecisionDto) {
    return this.svc.revoke(user, id, dto);
  }
}

// ── Refunds ──────────────────────────────────────────────────────────────────

@ApiTags('Admission / Fee Refunds')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/student-fees/refunds')
export class FeeRefundsController {
  constructor(private readonly svc: FeeRefundsService) {}

  @Post()
  @RequirePermission({ resource: 'fee_refunds', action: 'request' })
  @ApiOperation({ summary: 'Request a refund against a receipt' })
  request(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: CreateRefundDto) {
    return this.svc.request(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'fee_refunds', action: 'read' })
  findAll(@AdmissionUser() user: AdmissionPlatformUser, @Query() q: QueryRefundDto) {
    return this.svc.findAll(user.institute_id, q);
  }

  @Get(':id')
  @RequirePermission({ resource: 'fee_refunds', action: 'read' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(user.institute_id, id);
  }

  @Post(':id/approve')
  @RequirePermission({ resource: 'fee_refunds', action: 'approve' })
  @ApiOperation({ summary: 'Approve and pay out the refund: issues its number and puts the dues back on the student' })
  @ApiParam({ name: 'id', example: 1 })
  approve(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: ApproveRefundDto) {
    return this.svc.approve(user, id, dto);
  }

  @Post(':id/reject')
  @RequirePermission({ resource: 'fee_refunds', action: 'approve' })
  @ApiParam({ name: 'id', example: 1 })
  reject(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: DecisionDto) {
    return this.svc.reject(user, id, dto);
  }
}

// ── Reports ──────────────────────────────────────────────────────────────────

const FORMATS = ['json', 'xlsx', 'pdf', 'csv'] as const;
type Format = (typeof FORMATS)[number];

@ApiTags('Admission / Fee Reports')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/student-fees/reports')
export class FeeReportsController {
  constructor(
    private readonly svc: FeeReportsService,
    private readonly access: AdmissionAccessService,
  ) {}

  @Get()
  @RequirePermission({ resource: 'fee_reports', action: 'read' })
  @ApiOperation({ summary: 'List the available fee reports' })
  list() {
    return { reports: FEE_REPORT_KEYS, formats: FORMATS };
  }

  @Get(':report')
  @RequirePermission({ resource: 'fee_reports', action: 'read' })
  @ApiOperation({ summary: 'Run a fee report as JSON, or export it as Excel (xlsx), PDF or CSV (export needs fee_reports:export)' })
  @ApiParam({ name: 'report', enum: FEE_REPORT_KEYS })
  @ApiQuery({ name: 'format', enum: FORMATS, required: false })
  async run(
    @AdmissionUser() user: AdmissionPlatformUser,
    @Param('report') report: string,
    @Query() q: FeeReportQueryDto,
    @Res() res: Response,
  ) {
    const format = (q.format ?? 'json').toLowerCase() as Format;
    if (!FORMATS.includes(format)) throw new BadRequestException(`format must be one of ${FORMATS.join(', ')}`);
    if (format !== 'json') {
      await this.access.assertPermission(user, 'fee_reports', 'export', "Forbidden: exporting requires the 'export' permission on 'fee_reports'");
    }
    const table = await this.svc.build(user.institute_id, report, q);
    if (format === 'json') {
      res.json({ success: true, data: table });
      return;
    }
    const filename = `fees-${report}-${new Date().toISOString().slice(0, 10)}`;
    if (format === 'xlsx') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
      res.send(await this.svc.toXlsx(table));
    } else if (format === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
      res.send(await this.svc.toPdf(table));
    } else {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
      res.send(this.svc.toCsv(table));
    }
  }
}

// ── Parent logins (staff side) ───────────────────────────────────────────────

@ApiTags('Admission / Parent Fee Portal Access')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/parent-accounts')
export class ParentAccountsController {
  constructor(private readonly svc: ParentAccountsService) {}

  @Post()
  @RequirePermission({ resource: 'parent_accounts', action: 'manage' })
  @ApiOperation({ summary: 'Create a parent login and link it to students. The temporary password is returned once' })
  create(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: CreateParentAccountDto) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'parent_accounts', action: 'read' })
  findAll(@AdmissionUser() user: AdmissionPlatformUser, @Query() q: QueryParentAccountDto) {
    return this.svc.findAll(user.institute_id, q);
  }

  @Get(':id')
  @RequirePermission({ resource: 'parent_accounts', action: 'read' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(user.institute_id, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'parent_accounts', action: 'manage' })
  @ApiParam({ name: 'id', example: 1 })
  update(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateParentAccountDto) {
    return this.svc.update(user, id, dto);
  }

  @Post(':id/reset-password')
  @RequirePermission({ resource: 'parent_accounts', action: 'manage' })
  @ApiOperation({ summary: 'Issue a new temporary password (returned once) and clear any lockout' })
  @ApiParam({ name: 'id', example: 1 })
  resetPassword(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.resetPassword(user, id);
  }

  @Post(':id/students')
  @RequirePermission({ resource: 'parent_accounts', action: 'manage' })
  @ApiParam({ name: 'id', example: 1 })
  link(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: LinkParentStudentDto) {
    return this.svc.link(user, id, dto);
  }

  @Delete(':id/students/:confirmationId')
  @RequirePermission({ resource: 'parent_accounts', action: 'manage' })
  @ApiParam({ name: 'id', example: 1 })
  unlink(
    @AdmissionUser() user: AdmissionPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('confirmationId', ParseIntPipe) confirmationId: number,
  ) {
    return this.svc.unlink(user, id, confirmationId);
  }
}
