import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
} from '@nestjs/swagger';
import { AttendancePermissionsRegistryService } from './attendance-permissions-registry.service';
import {
  CreateAttendanceCustomPermissionDto,
  UpdateAttendanceCustomPermissionDto,
} from './dto/create-custom-permission.dto';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';

@ApiTags('Attendance / Dynamic Permissions Registry')
@ApiBearerAuth()
@UseGuards(AttendanceJwtGuard)
@Controller('api/attendance/permissions')
export class AttendancePermissionsRegistryController {
  constructor(private readonly svc: AttendancePermissionsRegistryService) {}

  @Get()
  @ApiOperation({
    summary: 'List all Attendance permissions from the DB (grouped by resource)',
  })
  listPermissions() {
    return this.svc.listPermissions();
  }

  @Post()
  @ApiOperation({
    summary: 'Register a new custom permission (Institute Admin only)',
  })
  createPermission(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Body() dto: CreateAttendanceCustomPermissionDto,
  ) {
    return this.svc.createPermission(actor, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get specific permission details' })
  @ApiParam({ name: 'id', description: 'permission_id (e.g. 1)' })
  getPermission(@Param('id', ParseIntPipe) id: number) {
    return this.svc.getPermission(id);
  }

  @Patch(':id')
  @ApiOperation({
    summary:
      'Update permission details or toggle active status (Institute Admin only)',
  })
  @ApiParam({ name: 'id', description: 'permission_id to update (e.g. 1)' })
  updatePermission(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAttendanceCustomPermissionDto,
  ) {
    return this.svc.updatePermission(actor, id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary:
      'Delete a custom permission (non-system permissions only, Institute Admin only)',
  })
  @ApiParam({ name: 'id', description: 'permission_id to delete (e.g. 1)' })
  deletePermission(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.deletePermission(actor, id);
  }
}
