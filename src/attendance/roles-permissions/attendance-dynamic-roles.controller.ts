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
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { AttendanceDynamicRolesService } from './attendance-dynamic-roles.service';
import { CreateAttendanceDynamicRoleDto } from './dto/create-dynamic-role.dto';
import { UpdateAttendanceDynamicRoleDto } from './dto/update-dynamic-role.dto';
import { AssignAttendanceUserToRoleDto } from './dto/assign-user.dto';
import { ResetAttendanceUserPasswordDto } from './dto/reset-password.dto';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';

@ApiTags('Attendance / Roles & Permissions')
@ApiBearerAuth()
@UseGuards(AttendanceJwtGuard)
@Controller('api/attendance/roles')
export class AttendanceDynamicRolesController {
  constructor(private readonly svc: AttendanceDynamicRolesService) {}

  @Get('permissions/catalog')
  @ApiOperation({
    summary: 'Get the full Attendance permission catalog (resources and actions)',
  })
  getPermissionCatalog() {
    return this.svc.getPermissionCatalog();
  }

  @Get('permissions/me')
  @ApiOperation({
    summary: 'Get the permission matrix of the currently authenticated user',
  })
  getMyPermissions(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.getMyPermissions(actor);
  }

  @Post('user-assignments')
  @ApiOperation({
    summary: 'Assign or re-assign a user to a role (Institute Admin only)',
  })
  assignUser(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Body() dto: AssignAttendanceUserToRoleDto,
  ) {
    return this.svc.assignUser(actor, dto);
  }

  @Get('user-assignments')
  @ApiOperation({
    summary:
      'List all user-role assignments for this institute (Institute Admin only)',
  })
  listAssignments(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.listUserAssignments(actor);
  }

  @Patch('user-assignments/:id/password')
  @ApiOperation({
    summary: 'Reset login password for an assigned user (Institute Admin only)',
  })
  @ApiParam({ name: 'id', description: 'assignment id (e.g. 1)' })
  resetPassword(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResetAttendanceUserPasswordDto,
  ) {
    return this.svc.resetUserPassword(actor, id, dto.new_password);
  }

  @Delete('user-assignments/:id')
  @ApiOperation({
    summary: 'Revoke a user role assignment (Institute Admin only)',
  })
  @ApiParam({ name: 'id', description: 'assignment id (e.g. 1)' })
  revokeAssignment(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.revokeUser(actor, id);
  }

  @Post()
  @ApiOperation({
    summary: 'Create a custom Attendance role (Institute Admin only)',
  })
  @ApiResponse({ status: 201, description: 'Role created' })
  createRole(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Body() dto: CreateAttendanceDynamicRoleDto,
  ) {
    return this.svc.createRole(actor, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'List all Attendance roles for this institute (Institute Admin only)',
  })
  listRoles(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.listRoles(actor);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get a role with its user assignments (Institute Admin only)',
  })
  @ApiParam({ name: 'id', description: 'role_id (e.g. 1)' })
  getRole(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.getRole(actor, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a Attendance role (Institute Admin only)' })
  @ApiParam({ name: 'id', description: 'role_id to update (e.g. 1)' })
  updateRole(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAttendanceDynamicRoleDto,
  ) {
    return this.svc.updateRole(actor, id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary:
      'Delete a Attendance role with no assigned users (Institute Admin only)',
  })
  @ApiParam({ name: 'id', description: 'role_id to delete (e.g. 1)' })
  deleteRole(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.deleteRole(actor, id);
  }
}
