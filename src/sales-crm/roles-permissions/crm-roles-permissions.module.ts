import { Module } from '@nestjs/common';
import { CrmDynamicRolesController } from './crm-dynamic-roles.controller';
import { CrmDynamicRolesService } from './crm-dynamic-roles.service';
import { CrmPermissionsRegistryController } from './crm-permissions-registry.controller';
import { CrmPermissionsRegistryService } from './crm-permissions-registry.service';
import { CrmAuthModule } from '../auth/crm-auth.module';

@Module({
  imports: [CrmAuthModule],
  controllers: [CrmDynamicRolesController, CrmPermissionsRegistryController],
  providers: [CrmDynamicRolesService, CrmPermissionsRegistryService],
  exports: [CrmDynamicRolesService, CrmPermissionsRegistryService],
})
export class CrmRolesPermissionsModule {}
