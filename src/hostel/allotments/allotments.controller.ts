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
import { HostelJwtGuard } from '../auth/hostel-jwt.guard';
import { HostelInstituteAdminViewOnlyGuard } from '../auth/hostel-institute-admin-view-only.guard';
import { HostelPermissionsGuard } from '../auth/hostel-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { HostelUser } from '../auth/hostel-user.decorator';
import type { HoActor } from '../common/ho-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { HostelPlatformUser } from '../auth/hostel-auth.service';
import { AllotmentsService } from './allotments.service';
import { TransferRequestsService } from './transfer-requests.service';
import {
  ApproveTransferRequestDto,
  QueryAllotmentDto,
  QueryTransferRequestDto,
  RejectTransferRequestDto,
} from './dto/allotment.dto';

@ApiTags('Hostel / Allotments')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    HostelJwtGuard,
    HostelInstituteAdminViewOnlyGuard,
    HostelPermissionsGuard,
  ),
)
@Controller('api/hostel/allotments')
export class AllotmentsController {
  constructor(private readonly svc: AllotmentsService) {}

  @Get()
  @RequirePermission({ resource: 'allotments', action: 'read' })
  @ApiOperation({
    summary:
      'List allotments — filter by resident, room, block, academic year, status and allotment date range',
  })
  @RequirePlatformPermission('erp.hostel.allotment.view', { scope: 'branch', anyBranch: true })
  findAll(
    @HostelUser() user: HoActor,
    @Query() query: QueryAllotmentDto,
  ) {
    return this.svc.findAll(user, query);
  }

  @Get(':id')
  @RequirePermission({ resource: 'allotments', action: 'read' })
  @ApiOperation({ summary: 'Get an allotment' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.view', { scope: 'branch', anyBranch: true })
  findOne(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user, id);
  }
}

@ApiTags('Hostel / Transfer Requests')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    HostelJwtGuard,
    HostelInstituteAdminViewOnlyGuard,
    HostelPermissionsGuard,
  ),
)
@Controller('api/hostel/transfer-requests')
export class TransferRequestsController {
  constructor(private readonly svc: TransferRequestsService) {}

  @Get()
  @RequirePermission({ resource: 'transfer_requests', action: 'read' })
  @ApiOperation({
    summary: 'List transfer requests (status, resident, rooms, date range)',
  })
  @RequirePlatformPermission('erp.hostel.allotment.view', { scope: 'branch', anyBranch: true })
  findAll(
    @HostelUser() user: HoActor,
    @Query() query: QueryTransferRequestDto,
  ) {
    return this.svc.findAll(user, query);
  }

  @Get(':id')
  @RequirePermission({ resource: 'transfer_requests', action: 'read' })
  @ApiOperation({ summary: 'Get a transfer request' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.view', { scope: 'branch', anyBranch: true })
  findOne(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user, id);
  }

  @Post(':id/approve')
  @RequirePermission({ resource: 'transfer_requests', action: 'approve' })
  @ApiOperation({
    summary:
      'Approve: validates room/bed/capacity, closes the current allotment as transferred and opens the new one — one transaction',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.approve', { scope: 'branch', anyBranch: true })
  approve(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApproveTransferRequestDto,
  ) {
    return this.svc.approve(user, id, dto);
  }

  @Post(':id/reject')
  @RequirePermission({ resource: 'transfer_requests', action: 'approve' })
  @ApiOperation({ summary: 'Reject a pending request (remarks required)' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.approve', { scope: 'branch', anyBranch: true })
  reject(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectTransferRequestDto,
  ) {
    return this.svc.reject(user, id, dto);
  }

  @Post(':id/cancel')
  @RequirePermission({ resource: 'transfer_requests', action: 'cancel' })
  @ApiOperation({ summary: 'Cancel a pending request' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.manage', { scope: 'branch', anyBranch: true })
  cancel(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.cancel(user, id);
  }
}
