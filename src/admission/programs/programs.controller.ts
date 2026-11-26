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
import { ProgramsService } from './programs.service';
import {
  CreateAdmissionProgramDto,
  QueryAdmissionProgramDto,
  UpdateAdmissionProgramDto,
} from './dto/program.dto';

@ApiTags('Admission / Programs')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    AdmissionJwtGuard,
    AdmissionInstituteAdminViewOnlyGuard,
    AdmissionPermissionsGuard,
  ),
)
@Controller('api/admission/programs')
export class ProgramsController {
  constructor(private readonly svc: ProgramsService) {}

  @Post()
  @RequirePlatformPermission('erp.admission.config.manage', { scope: 'all' })
  @RequirePermission({ resource: 'programs', action: 'create' })
  @ApiOperation({
    summary: 'Create a program (class/course being admitted into)',
  })
  create(
    @AdmissionUser() user: AdmActor,
    @Body() dto: CreateAdmissionProgramDto,
  ) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePlatformPermission('erp.admission.program.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'programs', action: 'read' })
  @ApiOperation({ summary: 'List/search/paginate programs' })
  findAll(
    @AdmissionUser() user: AdmActor,
    @Query() query: QueryAdmissionProgramDto,
  ) {
    return this.svc.findAll(user.institute_id, query);
  }

  @Get(':id')
  @RequirePlatformPermission('erp.admission.program.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'programs', action: 'read' })
  @ApiOperation({ summary: 'Get a program' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user.institute_id, id);
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.admission.config.manage', { scope: 'all' })
  @RequirePermission({ resource: 'programs', action: 'update' })
  @ApiOperation({
    summary:
      'Update a program (seats cannot drop below seats already held by offers/admissions)',
  })
  @ApiParam({ name: 'id', example: 1 })
  update(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAdmissionProgramDto,
  ) {
    return this.svc.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePlatformPermission('erp.admission.config.manage', { scope: 'all' })
  @RequirePermission({ resource: 'programs', action: 'delete' })
  @ApiOperation({
    summary: 'Soft-delete a program with no applications/enquiries',
  })
  @ApiParam({ name: 'id', example: 1 })
  remove(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.remove(user, id);
  }
}
