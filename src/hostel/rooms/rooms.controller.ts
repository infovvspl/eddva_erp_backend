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
import { PageQueryDto } from '../common/page-query.dto';
import { AllotmentsService } from '../allotments/allotments.service';
import { RoomsService } from './rooms.service';
import {
  CreateHostelRoomDto,
  QueryHostelRoomDto,
  UpdateHostelRoomDto,
} from './dto/room.dto';

@ApiTags('Hostel / Rooms')
@ApiBearerAuth()
@UseGuards(
  PlatformOrLegacyGuard(
    HostelJwtGuard,
    HostelInstituteAdminViewOnlyGuard,
    HostelPermissionsGuard,
  ),
)
@Controller('api/hostel/rooms')
export class RoomsController {
  constructor(
    private readonly svc: RoomsService,
    private readonly allotments: AllotmentsService,
  ) {}

  @Post()
  @RequirePermission({ resource: 'rooms', action: 'create' })
  @ApiOperation({ summary: 'Create a room in a block' })
  @RequirePlatformPermission('erp.hostel.room.manage', { scope: 'branch', anyBranch: true })
  create(
    @HostelUser() user: HoActor,
    @Body() dto: CreateHostelRoomDto,
  ) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'rooms', action: 'read' })
  @ApiOperation({
    summary:
      'List/search rooms — filter by block, floor, room type, status, block gender; each row carries occupied/vacant',
  })
  @RequirePlatformPermission('erp.hostel.room.view', { scope: 'branch', anyBranch: true })
  findAll(
    @HostelUser() user: HoActor,
    @Query() query: QueryHostelRoomDto,
  ) {
    return this.svc.findAll(user, query);
  }

  @Get(['vacancy', 'available'])
  @RequirePermission({ resource: 'rooms', action: 'read' })
  @ApiOperation({
    summary:
      'Rooms with a free place (available = not full, not under maintenance), with vacant counts',
  })
  @RequirePlatformPermission('erp.hostel.room.view', { scope: 'branch', anyBranch: true })
  vacancy(
    @HostelUser() user: HoActor,
    @Query() query: QueryHostelRoomDto,
  ) {
    return this.svc.vacancy(user, query);
  }

  @Get(':id')
  @RequirePermission({ resource: 'rooms', action: 'read' })
  @ApiOperation({ summary: 'Get a room with its block, beds and occupancy' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.room.view', { scope: 'branch', anyBranch: true })
  findOne(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.findOne(user, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'rooms', action: 'update' })
  @ApiOperation({
    summary:
      'Update a room; set status to under_maintenance/available. Capacity cannot drop below current occupancy',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.room.manage', { scope: 'branch', anyBranch: true })
  update(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateHostelRoomDto,
  ) {
    return this.svc.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'rooms', action: 'delete' })
  @ApiOperation({ summary: 'Soft-delete a room with no current residents' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.room.manage', { scope: 'branch', anyBranch: true })
  remove(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.remove(user, id);
  }

  @Get(':id/occupancy')
  @RequirePermission({ resource: 'rooms', action: 'read' })
  @ApiOperation({ summary: 'Room occupancy: capacity, occupied, vacant, beds' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.room.view', { scope: 'branch', anyBranch: true })
  occupancy(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.occupancyOf(user, id);
  }

  @Get(':id/residents')
  @RequirePermission({ resource: 'residents', action: 'read' })
  @ApiOperation({ summary: 'Residents currently living in the room' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.resident.view', { scope: 'branch', anyBranch: true })
  residents(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.currentResidents(user, id);
  }

  @Get(':id/allotment-history')
  @RequirePermission({ resource: 'allotments', action: 'read' })
  @ApiOperation({
    summary:
      'Every stay ever recorded in this room (active, vacated and transferred), newest first',
  })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.hostel.allotment.view', { scope: 'branch', anyBranch: true })
  allotmentHistory(
    @HostelUser() user: HoActor,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: PageQueryDto,
  ) {
    return this.allotments.roomHistory(user, id, query);
  }
}
