import {
  Body,
  Controller,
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
import { ApplicantsService } from './applicants.service';
import {
  CreateApplicantDto,
  QueryApplicantDto,
  UpdateApplicantDto,
} from './dto/applicant.dto';

@ApiTags('Admission / Applicants')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    AdmissionJwtGuard,
    AdmissionInstituteAdminViewOnlyGuard,
    AdmissionPermissionsGuard,
  ),
)
@Controller('api/admission/applicants')
export class ApplicantsController {
  constructor(private readonly svc: ApplicantsService) {}

  @Post()
  @RequirePlatformPermission('erp.admission.applicant.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  @RequirePermission({ resource: 'applicants', action: 'create' })
  @ApiOperation({
    summary:
      'Create an applicant (the person). 409 DUPLICATE_APPLICANT if the same person already exists',
  })
  create(
    @AdmissionUser() user: AdmActor,
    @Body() dto: CreateApplicantDto,
  ) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePlatformPermission('erp.admission.applicant.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'applicants', action: 'read' })
  @ApiOperation({
    summary: 'Search/paginate applicants (use before creating one)',
  })
  findAll(
    @AdmissionUser() user: AdmActor,
    @Query() query: QueryApplicantDto,
  ) {
    return this.svc.findAll(user, query);
  }

  @Get(':id')
  @RequirePlatformPermission('erp.admission.applicant.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'applicants', action: 'read' })
  @ApiOperation({ summary: 'Get an applicant with all of their applications' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user, id);
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.admission.applicant.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'applicants', action: 'update' })
  @ApiOperation({ summary: 'Update an applicant' })
  @ApiParam({ name: 'id', example: 1 })
  update(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateApplicantDto,
  ) {
    return this.svc.update(user, id, dto);
  }
}
