import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam, ApiQuery } from '@nestjs/swagger';
import { TransportJwtGuard } from '../auth/transport-jwt.guard';
import { TransportInstituteAdminViewOnlyGuard } from '../auth/transport-institute-admin-view-only.guard';
import { TransportPermissionsGuard } from '../auth/transport-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { TransportUser } from '../auth/transport-user.decorator';
import type { TrActor } from '../common/tr-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { TransportPlatformUser } from '../auth/transport-auth.service';
import { DriversService } from './drivers.service';
import { CreateDriverDto } from './dto/create-driver.dto';
import { UpdateDriverDto } from './dto/update-driver.dto';
import { CreateDriverDocumentDto } from './dto/create-driver-document.dto';
import { AssignVehicleToDriverDto } from './dto/assign-vehicle-to-driver.dto';

@ApiTags('Transport / Drivers')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(TransportJwtGuard, TransportInstituteAdminViewOnlyGuard, TransportPermissionsGuard))
@Controller('api/transport/drivers')
export class DriversController {
  constructor(private readonly driversService: DriversService) {}

  @Post()
  @RequirePermission({ resource: 'drivers', action: 'manage' })
  @ApiOperation({ summary: 'Create a driver' })
  @RequirePlatformPermission('erp.transport.driver.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  create(@Body() dto: CreateDriverDto, @TransportUser() user: TrActor) {
    return this.driversService.create(user.institute_id, dto, user.eddva_user_id, user);
  }

  @Get()
  @RequirePermission({ resource: 'drivers', action: 'view' })
  @ApiOperation({ summary: 'List/search drivers' })
  @ApiQuery({ name: 'search', required: false })
  @RequirePlatformPermission('erp.transport.driver.view', { scope: 'branch', anyBranch: true })
  findAll(@TransportUser() user: TrActor, @Query('search') search?: string) {
    return this.driversService.findAll(user.institute_id, search, user);
  }

  @Get(':id')
  @RequirePermission({ resource: 'drivers', action: 'view' })
  @ApiOperation({ summary: 'Get a driver' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.transport.driver.view', { scope: 'branch', anyBranch: true })
  findOne(@TransportUser() user: TrActor, @Param('id', ParseIntPipe) id: number) {
    return this.driversService.findOne(user.institute_id, id, user);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'drivers', action: 'manage' })
  @ApiOperation({ summary: 'Update a driver' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.transport.driver.manage', { scope: 'branch', anyBranch: true })
  update(@TransportUser() user: TrActor, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateDriverDto) {
    return this.driversService.update(user.institute_id, id, dto, user.eddva_user_id, user);
  }

  @Post(':id/documents')
  @RequirePermission({ resource: 'drivers', action: 'manage' })
  @ApiOperation({ summary: 'Add a compliance document for a driver' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.transport.driver.manage', { scope: 'branch', anyBranch: true })
  addDocument(@TransportUser() user: TrActor, @Param('id', ParseIntPipe) id: number, @Body() dto: CreateDriverDocumentDto) {
    return this.driversService.addDocument(user.institute_id, id, dto, user.eddva_user_id, user);
  }

  @Get(':id/documents')
  @RequirePermission({ resource: 'drivers', action: 'view' })
  @ApiOperation({ summary: 'Get all documents for a driver' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.transport.driver.view', { scope: 'branch', anyBranch: true })
  getDocuments(@TransportUser() user: TrActor, @Param('id', ParseIntPipe) id: number) {
    return this.driversService.getDocuments(user.institute_id, id, user);
  }

  @Post(':id/vehicles/:vehicleId')
  @RequirePermission({ resource: 'drivers', action: 'manage' })
  @ApiOperation({ summary: 'Assign a vehicle to a driver (recorded in vehicle history)' })
  @ApiParam({ name: 'id', example: 1 })
  @ApiParam({ name: 'vehicleId', example: 1 })
  @RequirePlatformPermission('erp.transport.driver.manage', { scope: 'branch', anyBranch: true })
  assignVehicle(
    @TransportUser() user: TrActor,
    @Param('id', ParseIntPipe) id: number,
    @Param('vehicleId', ParseIntPipe) vehicleId: number,
    @Body() dto: AssignVehicleToDriverDto,
  ) {
    return this.driversService.assignVehicle(user.institute_id, id, vehicleId, dto, user.eddva_user_id, user);
  }

  @Get(':id/vehicles')
  @RequirePermission({ resource: 'drivers', action: 'view' })
  @ApiOperation({ summary: 'Get vehicle assignment history for a driver' })
  @ApiParam({ name: 'id', example: 1 })
  @RequirePlatformPermission('erp.transport.driver.view', { scope: 'branch', anyBranch: true })
  getVehicleHistory(@TransportUser() user: TrActor, @Param('id', ParseIntPipe) id: number) {
    return this.driversService.getVehicleHistory(user.institute_id, id, user);
  }
}
