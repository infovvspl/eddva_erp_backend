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
import { SessionsService } from './sessions.service';
import {
  CreateAdmissionSessionDto,
  QueryAdmissionSessionDto,
  UpdateAdmissionSessionDto,
} from './dto/session.dto';

@ApiTags('Admission / Academic Sessions')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    AdmissionJwtGuard,
    AdmissionInstituteAdminViewOnlyGuard,
    AdmissionPermissionsGuard,
  ),
)
@Controller('api/admission/sessions')
export class SessionsController {
  constructor(private readonly svc: SessionsService) {}

  @Post()
  @RequirePlatformPermission('erp.admission.config.manage', { scope: 'all' })
  @RequirePermission({ resource: 'sessions', action: 'create' })
  @ApiOperation({ summary: 'Create an academic session' })
  create(
    @AdmissionUser() user: AdmActor,
    @Body() dto: CreateAdmissionSessionDto,
  ) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePlatformPermission('erp.admission.session.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'sessions', action: 'read' })
  @ApiOperation({ summary: 'List/search/filter/paginate academic sessions' })
  findAll(
    @AdmissionUser() user: AdmActor,
    @Query() query: QueryAdmissionSessionDto,
  ) {
    return this.svc.findAll(user.institute_id, query);
  }

  @Get(':id')
  @RequirePlatformPermission('erp.admission.session.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'sessions', action: 'read' })
  @ApiOperation({ summary: 'Get an academic session' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user.institute_id, id);
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.admission.config.manage', { scope: 'all' })
  @RequirePermission({ resource: 'sessions', action: 'update' })
  @ApiOperation({
    summary: 'Update an academic session (status changes included)',
  })
  @ApiParam({ name: 'id', example: 1 })
  update(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAdmissionSessionDto,
  ) {
    return this.svc.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePlatformPermission('erp.admission.config.manage', { scope: 'all' })
  @RequirePermission({ resource: 'sessions', action: 'delete' })
  @ApiOperation({ summary: 'Soft-delete a session that has no applications' })
  @ApiParam({ name: 'id', example: 1 })
  remove(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.remove(user, id);
  }
}
