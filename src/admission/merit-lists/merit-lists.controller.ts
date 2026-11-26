import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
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
import { MeritListsService } from './merit-lists.service';
import {
  CreateMeritListDto,
  QueryMeritListDto,
  ReplaceMeritEntriesDto,
  UpdateMeritListDto,
} from './dto/merit-list.dto';

@ApiTags('Admission / Merit Lists')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    AdmissionJwtGuard,
    AdmissionInstituteAdminViewOnlyGuard,
    AdmissionPermissionsGuard,
  ),
)
@Controller('api/admission/merit-lists')
export class MeritListsController {
  constructor(private readonly svc: MeritListsService) {}

  @Post()
  @RequirePermission({ resource: 'merit_lists', action: 'create' })
  @ApiOperation({
    summary: 'Create a draft merit list (optionally with ranked entries)',
  })
  @RequirePlatformPermission('erp.admission.merit_list.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  create(
    @AdmissionUser() user: AdmActor,
    @Body() dto: CreateMeritListDto,
  ) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'merit_lists', action: 'read' })
  @ApiOperation({
    summary: 'List merit lists (filter by session, program, published/draft)',
  })
  @RequirePlatformPermission('erp.admission.merit_list.view', { scope: 'branch', anyBranch: true })
  findAll(
    @AdmissionUser() user: AdmActor,
    @Query() query: QueryMeritListDto,
  ) {
    return this.svc.findAll(user, query);
  }

  @Get(':id')
  @RequirePermission({ resource: 'merit_lists', action: 'read' })
  @ApiOperation({ summary: 'Get a merit list with ranked entries' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.merit_list.view', { scope: 'branch', anyBranch: true })
  findOne(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'merit_lists', action: 'update' })
  @ApiOperation({ summary: 'Edit name/criteria of a draft merit list' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.merit_list.manage', { scope: 'branch', anyBranch: true })
  update(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateMeritListDto,
  ) {
    return this.svc.update(user, id, dto);
  }

  @Put(':id/entries')
  @RequirePermission({ resource: 'merit_lists', action: 'update' })
  @ApiOperation({ summary: 'Replace all entries of a draft merit list' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.merit_list.manage', { scope: 'branch', anyBranch: true })
  replaceEntries(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReplaceMeritEntriesDto,
  ) {
    return this.svc.replaceEntries(user, id, dto);
  }

  @Post(':id/publish')
  @RequirePermission({ resource: 'merit_lists', action: 'publish' })
  @ApiOperation({
    summary:
      'Publish a draft merit list (irreversible): selected → shortlisted, waitlisted → waitlisted applications',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.admission.merit_list.publish', { scope: 'branch', anyBranch: true })
  publish(
    @AdmissionUser() user: AdmActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.publish(user, id);
  }
}
