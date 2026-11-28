import { Module } from '@nestjs/common';
import { CrmAuthController } from './crm-auth.controller';
import { CrmAuthService } from './crm-auth.service';
import { CrmJwtGuard } from './crm-jwt.guard';
import { CrmPermissionsGuard } from './crm-permissions.guard';
import { CrmAccessService } from '../common/crm-access.service';

@Module({
  controllers: [CrmAuthController],
  providers: [
    CrmAuthService,
    CrmJwtGuard,
    CrmPermissionsGuard,
    CrmAccessService,
  ],
  exports: [CrmAuthService, CrmJwtGuard, CrmPermissionsGuard, CrmAccessService],
})
export class CrmAuthModule {}
