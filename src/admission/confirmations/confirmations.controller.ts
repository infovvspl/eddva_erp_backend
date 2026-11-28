import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
} from '@nestjs/swagger';
import { AdmissionJwtGuard } from '../auth/admission-jwt.guard';
import { AdmissionInstituteAdminViewOnlyGuard } from '../auth/admission-institute-admin-view-only.guard';
import { AdmissionPermissionsGuard } from '../auth/admission-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AdmissionUser } from '../auth/admission-user.decorator';
import type { AdmActor } from '../common/adm-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { AdmissionPlatformUser } from '../auth/admission-auth.service';
import { ConfirmationsService } from './confirmations.service';
import { LmsSyncService } from '../lms-sync/lms-sync.service';
import { FeeLedgerService } from '../student-fees/ledger/fee-ledger.service';
import {
  CancelConfirmationDto,
  LinkStudentDto,
  QueryConfirmationDto,
} from './dto/confirmation.dto';

const GUARDS = [
  AdmissionJwtGuard,
  AdmissionInstituteAdminViewOnlyGuard,
  AdmissionPermissionsGuard,
] as const;

@ApiTags('Admission / Confirmation')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(...GUARDS))
@Controller('api/admission/applications/:applicationId')
export class ApplicationConfirmationController {
  constructor(
    private readonly svc: ConfirmationsService,
    private readonly lmsSync: LmsSyncService,
    private readonly fees: FeeLedgerService,
  ) {}

  @Post('confirm')
  @RequirePermission({ resource: 'confirmations', action: 'create' })
  @ApiOperation({
    summary:
      'Confirm the admission (atomic). Requires an accepted offer and a fully paid admission fee; issues the enrollment number. 409 if already confirmed',
  })
  @ApiParam({ name: 'applicationId', example: 1 })
  @RequirePlatformPermission('erp.admission.confirmation.manage', { scope: 'branch', anyBranch: true })
  async confirm(
    @AdmissionUser() user: AdmActor,
    @Param('applicationId', ParseIntPipe) applicationId: number,
  ) {
    const confirmation = await this.svc.confirm(user, applicationId);
    // Push the new student to the LMS in the background; failures stay `pending` and are retried.
    this.lmsSync.trigger(confirmation.confirmation_id);
    // Raise the new student's fees from the fee structures, if any are configured. Never blocks the confirmation.
    await this.fees.autoGenerateForNewStudent(user, confirmation.confirmation_id, confirmation.application.session.session_id);
    return confirmation;
  }

  @Get('confirmation')
  @RequirePermission({ resource: 'confirmations', action: 'read' })
  @ApiOperation({
    summary:
      "The application's confirmation, enrollment number and Student link status",
  })
  @ApiParam({ name: 'applicationId', example: 1 })
  @RequirePlatformPermission('erp.admission.confirmation.view', { scope: 'branch', anyBranch: true })
  get(
    @AdmissionUser() user: AdmActor,
    @Param('applicationId', ParseIntPipe) applicationId: number,
  ) {
    return this.svc.getForApplication(user, applicationId);
  }

  @Post('confirmation/cancel')
  @RequirePermission({ resource: 'confirmations', action: 'cancel' })
  @ApiOperation({
    summary:
      'Cancel a confirmation (application → cancelled, seat released). Blocked once a Student is linked',
  })
  @ApiParam({ name: 'applicationId', example: 1 })
  @RequirePlatformPermission('erp.admission.confirmation.manage', { scope: 'branch', anyBranch: true })
  cancel(
    @AdmissionUser() user: AdmActor,
    @Param('applicationId', ParseIntPipe) applicationId: number,
    @Body() dto: CancelConfirmationDto,
  ) {
    return this.svc.cancel(user, applicationId, dto);
  }
}

@ApiTags('Admission / Confirmation')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(...GUARDS))
@Controller('api/admission/confirmations')
export class ConfirmationsController {
  constructor(
    private readonly svc: ConfirmationsService,
    private readonly lmsSync: LmsSyncService,
  ) {}

  @Get()
  @RequirePermission({ resource: 'confirmations', action: 'read' })
  @ApiOperation({
    summary:
      'List confirmed admissions (filter by status, program, session, Student link status, date)',
  })
  @RequirePlatformPermission('erp.admission.confirmation.view', { scope: 'branch', anyBranch: true })
  findAll(
    @AdmissionUser() user: AdmActor,
    @Query() query: QueryConfirmationDto,
  ) {
    return this.svc.findAll(user, query);
  }

  @Get(':id')
  @RequirePermission({ resource: 'confirmations', action: 'read' })
  @ApiOperation({ summary: 'Get a confirmation' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.confirmation.view', { scope: 'branch', anyBranch: true })
  findOne(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user, id);
  }

  @Post(':id/link-student')
  @RequirePermission({ resource: 'confirmations', action: 'link_student' })
  @ApiOperation({
    summary:
      'Record the Student reference once the school core has created the Student for this confirmed admission',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.confirmation.manage', { scope: 'branch', anyBranch: true })
  linkStudent(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: LinkStudentDto,
  ) {
    return this.svc.linkStudent(user, id, dto);
  }

  @Post(':id/sync-lms')
  @RequirePermission({ resource: 'confirmations', action: 'link_student' })
  @ApiOperation({
    summary:
      'Retry pushing this confirmed admission to the LMS as a student. Result shows linked / failed / skipped',
  })
  @ApiParam({ name: 'id', example: 1 })
  async syncLms(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    await this.svc.findOne(user, id); // tenant check + 404
    return this.lmsSync.sync(id);
  }
}
