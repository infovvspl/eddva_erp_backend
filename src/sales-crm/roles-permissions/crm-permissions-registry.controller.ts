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
import { CrmPermissionsRegistryService } from './crm-permissions-registry.service';
import {
  CreateCrmCustomPermissionDto,
  UpdateCrmCustomPermissionDto,
} from './dto/create-custom-permission.dto';
import { CrmJwtGuard } from '../auth/crm-jwt.guard';
import { CrmUser } from '../auth/crm-user.decorator';
import type { CrmPlatformUser } from '../auth/crm-auth.service';

@ApiTags('Sales CRM / Dynamic Permissions Registry')
@ApiBearerAuth()
@UseGuards(CrmJwtGuard)
@Controller('api/sales-crm/permissions')
export class CrmPermissionsRegistryController {
  constructor(private readonly svc: CrmPermissionsRegistryService) {}

  @Get()
  @ApiOperation({
    summary: 'List all Sales CRM permissions from the DB (grouped by resource)',
  })
  listPermissions() {
    return this.svc.listPermissions();
  }

  @Post()
  @ApiOperation({
    summary: 'Register a new custom permission (Institute Admin only)',
  })
  createPermission(
    @CrmUser() actor: CrmPlatformUser,
    @Body() dto: CreateCrmCustomPermissionDto,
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
    @CrmUser() actor: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCrmCustomPermissionDto,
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
    @CrmUser() actor: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.svc.deletePermission(actor, id);
  }
}
