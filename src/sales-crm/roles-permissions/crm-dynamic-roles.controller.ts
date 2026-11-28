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
import { CrmDynamicRolesService } from './crm-dynamic-roles.service';
import { CreateCrmDynamicRoleDto } from './dto/create-dynamic-role.dto';
import { UpdateCrmDynamicRoleDto } from './dto/update-dynamic-role.dto';
import { AssignCrmUserToRoleDto } from './dto/assign-user.dto';
import { ResetCrmUserPasswordDto } from './dto/reset-password.dto';
import { CrmJwtGuard } from '../auth/crm-jwt.guard';
import { CrmUser } from '../auth/crm-user.decorator';
import type { CrmPlatformUser } from '../auth/crm-auth.service';

@ApiTags('Sales CRM / Roles & Permissions')
@ApiBearerAuth()
@UseGuards(CrmJwtGuard)
@Controller('api/sales-crm/roles')
export class CrmDynamicRolesController {
  constructor(private readonly svc: CrmDynamicRolesService) {}

  @Get('permissions/catalog')
  @ApiOperation({
    summary:
      'Get the full Sales CRM permission catalog (resources and actions)',
  })
  getPermissionCatalog() {
    return this.svc.getPermissionCatalog();
  }

  @Get('permissions/me')
  @ApiOperation({
    summary: 'Get the permission matrix of the currently authenticated user',
  })
  getMyPermissions(@CrmUser() actor: CrmPlatformUser) {
    return this.svc.getMyPermissions(actor);
  }

  @Post('user-assignments')
  @ApiOperation({
    summary: 'Assign or re-assign a user to a role (Institute Admin only)',
  })
  assignUser(
    @CrmUser() actor: CrmPlatformUser,
    @Body() dto: AssignCrmUserToRoleDto,
  ) {
    return this.svc.assignUser(actor, dto);
  }

  @Get('user-assignments')
  @ApiOperation({
    summary:
      'List all user-role assignments for this institute (Institute Admin only)',
  })
  listAssignments(@CrmUser() actor: CrmPlatformUser) {
    return this.svc.listUserAssignments(actor);
  }

  @Patch('user-assignments/:id/password')
  @ApiOperation({
    summary: 'Reset login password for an assigned user (Institute Admin only)',
  })
  @ApiParam({ name: 'id', description: 'assignment id (e.g. 1)' })
  resetPassword(
    @CrmUser() actor: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResetCrmUserPasswordDto,
  ) {
    return this.svc.resetUserPassword(actor, id, dto.new_password);
  }

  @Delete('user-assignments/:id')
  @ApiOperation({
    summary: 'Revoke a user role assignment (Institute Admin only)',
  })
  @ApiParam({ name: 'id', description: 'assignment id (e.g. 1)' })
  revokeAssignment(
    @CrmUser() actor: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.revokeUser(actor, id);
  }

  @Post()
  @ApiOperation({
    summary: 'Create a custom Sales CRM role (Institute Admin only)',
  })
  @ApiResponse({ status: 201, description: 'Role created' })
  createRole(
    @CrmUser() actor: CrmPlatformUser,
    @Body() dto: CreateCrmDynamicRoleDto,
  ) {
    return this.svc.createRole(actor, dto);
  }

  @Get()
  @ApiOperation({
    summary:
      'List all Sales CRM roles for this institute (Institute Admin only)',
  })
  listRoles(@CrmUser() actor: CrmPlatformUser) {
    return this.svc.listRoles(actor);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get a role with its user assignments (Institute Admin only)',
  })
  @ApiParam({ name: 'id', description: 'role_id (e.g. 1)' })
  getRole(
    @CrmUser() actor: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.getRole(actor, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a Sales CRM role (Institute Admin only)' })
  @ApiParam({ name: 'id', description: 'role_id to update (e.g. 1)' })
  updateRole(
    @CrmUser() actor: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCrmDynamicRoleDto,
  ) {
    return this.svc.updateRole(actor, id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary:
      'Delete a Sales CRM role with no assigned users (Institute Admin only)',
  })
  @ApiParam({ name: 'id', description: 'role_id to delete (e.g. 1)' })
  deleteRole(
    @CrmUser() actor: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.deleteRole(actor, id);
  }
}
