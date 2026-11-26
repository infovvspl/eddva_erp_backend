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
import { HostelJwtGuard } from '../auth/hostel-jwt.guard';
import { HostelInstituteAdminViewOnlyGuard } from '../auth/hostel-institute-admin-view-only.guard';
import { HostelPermissionsGuard } from '../auth/hostel-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { HostelUser } from '../auth/hostel-user.decorator';
import type { HoActor } from '../common/ho-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { HostelPlatformUser } from '../auth/hostel-auth.service';
import { BedsService } from './beds.service';
import {
  CreateHostelBedDto,
  QueryHostelBedDto,
  UpdateHostelBedDto,
} from './dto/bed.dto';

@ApiTags('Hostel / Beds')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    HostelJwtGuard,
    HostelInstituteAdminViewOnlyGuard,
    HostelPermissionsGuard,
  ),
)
@Controller('api/hostel')
export class BedsController {
  constructor(private readonly svc: BedsService) {}

  @Post('rooms/:roomId/beds')
  @RequirePermission({ resource: 'beds', action: 'create' })
  @ApiOperation({
    summary:
      'Add a bed to a room (optional bed-level tracking; count cannot exceed room capacity)',
  })
  @ApiParam({ name: 'roomId', example: 1 })
  @RequirePlatformPermission('erp.hostel.room.manage', { scope: 'branch', anyBranch: true })
  create(
    @HostelUser() user: HoActor,
    @Param('roomId', ParseIntPipe) roomId: number,
    @Body() dto: CreateHostelBedDto,
  ) {
    return this.svc.create(user, roomId, dto);
  }

  @Get('rooms/:roomId/beds')
  @RequirePermission({ resource: 'beds', action: 'read' })
  @ApiOperation({ summary: 'Beds of a room' })
  @ApiParam({ name: 'roomId', example: 1 })
  @RequirePlatformPermission('erp.hostel.room.view', { scope: 'branch', anyBranch: true })
  listForRoom(
    @HostelUser() user: HoActor,
    @Param('roomId', ParseIntPipe) roomId: number,
    @Query() query: QueryHostelBedDto,
  ) {
    return this.svc.findAll(user, { ...query, room_id: roomId });
  }

  @Get('beds')
  @RequirePermission({ resource: 'beds', action: 'read' })
  @ApiOperation({ summary: 'List beds (filter by room, block, status)' })
  @RequirePlatformPermission('erp.hostel.room.view', { scope: 'branch', anyBranch: true })
  findAll(
    @HostelUser() user: HoActor,
    @Query() query: QueryHostelBedDto,
  ) {
    return this.svc.findAll(user, query);
  }

  @Get('beds/available')
  @RequirePermission({ resource: 'beds', action: 'read' })
  @ApiOperation({ summary: 'Vacant beds' })
  @RequirePlatformPermission('erp.hostel.room.view', { scope: 'branch', anyBranch: true })
  available(
    @HostelUser() user: HoActor,
    @Query() query: QueryHostelBedDto,
  ) {
    return this.svc.findAll(user, { ...query, status: 'vacant' });
  }

  @Get('beds/occupied')
  @RequirePermission({ resource: 'beds', action: 'read' })
  @ApiOperation({ summary: 'Occupied beds with the current resident' })
  @RequirePlatformPermission('erp.hostel.room.view', { scope: 'branch', anyBranch: true })
  occupied(
    @HostelUser() user: HoActor,
    @Query() query: QueryHostelBedDto,
  ) {
    return this.svc.findAll(user, {
      ...query,
      status: 'occupied',
    });
  }

  @Get('beds/occupancy')
  @RequirePermission({ resource: 'beds', action: 'read' })
  @ApiOperation({ summary: 'Bed occupancy summary (optionally for one block)' })
  @RequirePlatformPermission('erp.hostel.room.view', { scope: 'branch', anyBranch: true })
  occupancy(
    @HostelUser() user: HoActor,
    @Query('block_id') blockId?: string,
  ) {
    return this.svc.occupancy(
      user,
      blockId ? Number(blockId) : undefined,
    );
  }

  @Get('beds/:id')
  @RequirePermission({ resource: 'beds', action: 'read' })
  @ApiOperation({ summary: 'Get a bed with its current occupant' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.room.view', { scope: 'branch', anyBranch: true })
  findOne(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user, id);
  }

  @Patch('beds/:id')
  @RequirePermission({ resource: 'beds', action: 'update' })
  @ApiOperation({ summary: 'Rename a bed (status is derived from allotments)' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.room.manage', { scope: 'branch', anyBranch: true })
  update(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateHostelBedDto,
  ) {
    return this.svc.update(user, id, dto);
  }

  @Delete('beds/:id')
  @RequirePermission({ resource: 'beds', action: 'delete' })
  @ApiOperation({ summary: 'Soft-delete a vacant bed' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.room.manage', { scope: 'branch', anyBranch: true })
  remove(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.remove(user, id);
  }
}
