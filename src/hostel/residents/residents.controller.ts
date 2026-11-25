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
import { HostelJwtGuard } from '../auth/hostel-jwt.guard';
import { HostelInstituteAdminViewOnlyGuard } from '../auth/hostel-institute-admin-view-only.guard';
import { HostelPermissionsGuard } from '../auth/hostel-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { HostelUser } from '../auth/hostel-user.decorator';
import type { HoActor } from '../common/ho-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { HostelPlatformUser } from '../auth/hostel-auth.service';
import { PageQueryDto } from '../common/page-query.dto';
import { ResidentsService } from './residents.service';
import { AllotmentsService } from '../allotments/allotments.service';
import { TransferRequestsService } from '../allotments/transfer-requests.service';
import {
  CreateAllotmentDto,
  CreateTransferRequestDto,
  QueryTransferRequestDto,
  TransferResidentDto,
  VacateResidentDto,
} from '../allotments/dto/allotment.dto';
import {
  CreateHostelResidentDto,
  QueryHostelResidentDto,
  ReadmitResidentDto,
  ReinstateResidentDto,
  SuspendResidentDto,
  UpdateHostelResidentDto,
} from './dto/resident.dto';

@ApiTags('Hostel / Residents & Allotment')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    HostelJwtGuard,
    HostelInstituteAdminViewOnlyGuard,
    HostelPermissionsGuard,
  ),
)
@Controller('api/hostel/residents')
export class ResidentsController {
  constructor(
    private readonly svc: ResidentsService,
    private readonly allotments: AllotmentsService,
    private readonly transfers: TransferRequestsService,
  ) {}

  // ─── Residents ────────────────────────────────────────────────────────────

  @Post()
  @RequirePermission({ resource: 'residents', action: 'create' })
  @ApiOperation({
    summary:
      'Register a student as a hostel resident (links to the school student record via student_ref)',
  })
  @RequirePlatformPermission('erp.hostel.resident.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  create(
    @HostelUser() user: HoActor,
    @Body() dto: CreateHostelResidentDto,
  ) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'residents', action: 'read' })
  @ApiOperation({
    summary:
      'List/search residents — filter by status, gender, block, room, academic year, or unallotted only',
  })
  @RequirePlatformPermission('erp.hostel.resident.view', { scope: 'branch', anyBranch: true })
  findAll(
    @HostelUser() user: HoActor,
    @Query() query: QueryHostelResidentDto,
  ) {
    return this.svc.findAll(user, query);
  }

  @Get(':id')
  @RequirePermission({ resource: 'residents', action: 'read' })
  @ApiOperation({ summary: 'Get a resident with their current allotment' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.resident.view', { scope: 'branch', anyBranch: true })
  findOne(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'residents', action: 'update' })
  @ApiOperation({
    summary: 'Update resident/guardian details (student_ref is fixed)',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.resident.manage', { scope: 'branch', anyBranch: true })
  update(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateHostelResidentDto,
  ) {
    return this.svc.update(user, id, dto);
  }

  @Post(':id/suspend')
  @RequirePermission({ resource: 'residents', action: 'suspend' })
  @ApiOperation({
    summary:
      'Suspend an active resident (unused pending/approved gate passes are cancelled)',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.resident.suspend', { scope: 'branch', anyBranch: true })
  suspend(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SuspendResidentDto,
  ) {
    return this.svc.suspend(user, id, dto.reason);
  }

  @Post(':id/reinstate')
  @RequirePermission({ resource: 'residents', action: 'suspend' })
  @ApiOperation({ summary: 'Reinstate a suspended resident' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.resident.suspend', { scope: 'branch', anyBranch: true })
  reinstate(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReinstateResidentDto,
  ) {
    return this.svc.reinstate(user, id, dto.remarks);
  }

  @Post(':id/readmit')
  @RequirePermission({ resource: 'residents', action: 'update' })
  @ApiOperation({
    summary: 'Re-admit a vacated resident (keeps their history)',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.resident.suspend', { scope: 'branch', anyBranch: true })
  readmit(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReadmitResidentDto,
  ) {
    return this.svc.readmit(user, id, dto.admitted_on);
  }

  // ─── Allotment ────────────────────────────────────────────────────────────

  @Post(':id/allotment')
  @RequirePermission({ resource: 'allotments', action: 'create' })
  @ApiOperation({
    summary:
      'Allot a room (and bed where the room tracks beds). Enforces one active allotment, capacity, bed availability, maintenance and gender rules',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.manage', { scope: 'branch', anyBranch: true })
  allot(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateAllotmentDto,
  ) {
    return this.allotments.create(user, id, dto);
  }

  @Get(':id/allotment')
  @RequirePermission({ resource: 'allotments', action: 'read' })
  @ApiOperation({
    summary: 'Current (active) allotment of the resident, or null',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.view', { scope: 'branch', anyBranch: true })
  currentAllotment(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.allotments.current(user, id);
  }

  @Get(':id/allotment-history')
  @RequirePermission({ resource: 'allotments', action: 'read' })
  @ApiOperation({
    summary:
      'Every stay of the resident (active, vacated, transferred), newest first',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.view', { scope: 'branch', anyBranch: true })
  allotmentHistory(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: PageQueryDto,
  ) {
    return this.allotments.history(user, id, query);
  }

  @Post(':id/vacate')
  @RequirePermission({ resource: 'allotments', action: 'vacate' })
  @ApiOperation({
    summary:
      'Vacate the resident: closes the active allotment (kept as history), frees the bed, marks the resident vacated. Refused while the resident is out on a gate pass',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.manage', { scope: 'branch', anyBranch: true })
  vacate(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VacateResidentDto,
  ) {
    return this.allotments.vacate(user, id, dto);
  }

  @Post(':id/transfer')
  @RequirePermission({ resource: 'allotments', action: 'transfer' })
  @ApiOperation({
    summary:
      'Direct transfer to another room/bed: closes the current allotment as `transferred` and opens a new one, atomically',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.manage', { scope: 'branch', anyBranch: true })
  transfer(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: TransferResidentDto,
  ) {
    return this.allotments.transfer(user, id, dto);
  }

  @Post(':id/transfer-request')
  @RequirePermission({ resource: 'transfer_requests', action: 'create' })
  @ApiOperation({ summary: 'Raise a room transfer request for approval' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.manage', { scope: 'branch', anyBranch: true })
  requestTransfer(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreateTransferRequestDto,
  ) {
    return this.transfers.create(user, id, dto);
  }

  @Get(':id/transfer-history')
  @RequirePermission({ resource: 'transfer_requests', action: 'read' })
  @ApiOperation({
    summary: 'All transfer requests of the resident and their outcomes',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.view', { scope: 'branch', anyBranch: true })
  transferHistory(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: QueryTransferRequestDto,
  ) {
    return this.transfers.findAll(user, {
      ...query,
      resident_id: id,
    });
  }
}
