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
import { TestsService } from './tests.service';
import {
  CreateEntranceTestDto,
  QueryEntranceTestDto,
  RecordResultsDto,
  RegisterApplicantsDto,
  UpdateEntranceTestDto,
  UpdateRegistrationDto,
} from './dto/test.dto';

@ApiTags('Admission / Entrance Tests')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    AdmissionJwtGuard,
    AdmissionInstituteAdminViewOnlyGuard,
    AdmissionPermissionsGuard,
  ),
)
@Controller('api/admission/tests')
export class TestsController {
  constructor(private readonly svc: TestsService) {}

  @Post()
  @RequirePermission({ resource: 'tests', action: 'create' })
  @ApiOperation({ summary: 'Create an entrance test' })
  @RequirePlatformPermission('erp.admission.test.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  create(
    @AdmissionUser() user: AdmActor,
    @Body() dto: CreateEntranceTestDto,
  ) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'tests', action: 'read' })
  @ApiOperation({ summary: 'List/search/filter/paginate entrance tests' })
  @RequirePlatformPermission('erp.admission.test.view', { scope: 'branch', anyBranch: true })
  findAll(
    @AdmissionUser() user: AdmActor,
    @Query() query: QueryEntranceTestDto,
  ) {
    return this.svc.findAll(user, query);
  }

  @Get(':id')
  @RequirePermission({ resource: 'tests', action: 'read' })
  @ApiOperation({
    summary: 'Get an entrance test with registration/result counts',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.test.view', { scope: 'branch', anyBranch: true })
  findOne(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'tests', action: 'update' })
  @ApiOperation({ summary: 'Update an entrance test' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.test.manage', { scope: 'branch', anyBranch: true })
  update(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateEntranceTestDto,
  ) {
    return this.svc.update(user, id, dto);
  }

  @Post(':id/register')
  @RequirePermission({ resource: 'tests', action: 'register' })
  @ApiOperation({
    summary:
      'Register applications for the test and issue unique hall tickets (all-or-nothing batch). Optional stage — applications are never required to sit a test',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.test.register', { scope: 'branch', anyBranch: true })
  register(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RegisterApplicantsDto,
  ) {
    return this.svc.register(user, id, dto);
  }

  @Get(':id/registrations')
  @RequirePermission({ resource: 'tests', action: 'read' })
  @ApiOperation({ summary: 'Registrations (hall tickets) for a test' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.test.view', { scope: 'branch', anyBranch: true })
  listRegistrations(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.listRegistrations(user, id);
  }

  @Patch(':id/registrations/:registrationId')
  @RequirePermission({ resource: 'tests', action: 'register' })
  @ApiOperation({ summary: 'Mark an applicant appeared / absent' })
  @ApiParam({ name: 'id', example: 1 })
  @ApiParam({ name: 'registrationId', example: 1 })
  @RequirePlatformPermission('erp.admission.test.register', { scope: 'branch', anyBranch: true })
  updateRegistration(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Param('registrationId', ParseIntPipe) registrationId: number,
    @Body() dto: UpdateRegistrationDto,
  ) {
    return this.svc.updateRegistration(user, id, registrationId, dto);
  }

  @Post(':id/results')
  @RequirePermission({ resource: 'tests', action: 'record_results' })
  @ApiOperation({
    summary:
      'Record or correct marks for registered applicants; ranks are recomputed for the whole test',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.test.results', { scope: 'branch', anyBranch: true })
  recordResults(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RecordResultsDto,
  ) {
    return this.svc.recordResults(user, id, dto);
  }

  @Get(':id/results')
  @RequirePermission({ resource: 'tests', action: 'read' })
  @ApiOperation({ summary: 'Results for a test, best rank first' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.test.view', { scope: 'branch', anyBranch: true })
  getResults(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.getResults(user, id);
  }
}
