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
import { ApplicationsService } from './applications.service';
import {
  ChangeApplicationStatusDto,
  CreateApplicationDto,
  QueryApplicationDto,
  UpdateApplicationDto,
} from './dto/application.dto';

@ApiTags('Admission / Applications')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    AdmissionJwtGuard,
    AdmissionInstituteAdminViewOnlyGuard,
    AdmissionPermissionsGuard,
  ),
)
@Controller('api/admission/applications')
export class ApplicationsController {
  constructor(private readonly svc: ApplicationsService) {}

  @Post()
  @RequirePlatformPermission('erp.admission.application.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  @RequirePermission({ resource: 'applications', action: 'create' })
  @ApiOperation({
    summary:
      'Create an application (draft) for a new or existing applicant, optionally linked to a source enquiry. Application number is system-generated',
  })
  create(
    @AdmissionUser() user: AdmActor,
    @Body() dto: CreateApplicationDto,
  ) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePlatformPermission('erp.admission.application.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'applications', action: 'read' })
  @ApiOperation({
    summary:
      'List/search/filter/paginate applications with document, fee, test, interview and offer status columns',
  })
  findAll(
    @AdmissionUser() user: AdmActor,
    @Query() query: QueryApplicationDto,
  ) {
    return this.svc.findAll(user, query);
  }

  @Get(':id')
  @RequirePlatformPermission('erp.admission.application.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'applications', action: 'read' })
  @ApiOperation({
    summary:
      'Application detail: applicant, documents, fees, test, interview, merit, offer, payments, confirmation and seat availability',
  })
  @ApiParam({ name: 'id', example: 1 })
  findOne(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user, id);
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.admission.application.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'applications', action: 'update' })
  @ApiOperation({
    summary:
      'Update session/program/date while the application is still editable',
  })
  @ApiParam({ name: 'id', example: 1 })
  update(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateApplicationDto,
  ) {
    return this.svc.update(user, id, dto);
  }

  @Get(':id/status')
  @RequirePlatformPermission('erp.admission.application.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'applications', action: 'read' })
  @ApiOperation({
    summary:
      'Authoritative pipeline status, permitted next statuses, and supporting child-stage information',
  })
  @ApiParam({ name: 'id', example: 1 })
  getStatus(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.getStatus(user, id);
  }

  @Post(':id/status')
  @RequirePlatformPermission('erp.admission.application.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'applications', action: 'change_status' })
  @ApiOperation({
    summary:
      'Change application status. Review decisions (under_review/shortlisted/waitlisted/rejected) additionally require applications:review; offered/admitted are workflow-only',
  })
  @ApiParam({ name: 'id', example: 1 })
  changeStatus(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ChangeApplicationStatusDto,
  ) {
    return this.svc.changeStatus(user, id, dto);
  }

  @Get(':id/activity')
  @RequirePlatformPermission('erp.admission.application.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'applications', action: 'read' })
  @ApiOperation({
    summary:
      'Audit trail: status changes, document decisions, evaluation scores, offers, payments — with actor and timestamp',
  })
  @ApiParam({ name: 'id', example: 1 })
  activity(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.activity(user, id);
  }

  @Delete(':id')
  @RequirePlatformPermission('erp.admission.application.delete', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'applications', action: 'delete' })
  @ApiOperation({
    summary: 'Soft-delete a draft/rejected/cancelled application',
  })
  @ApiParam({ name: 'id', example: 1 })
  remove(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.remove(user, id);
  }
}
