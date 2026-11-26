import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PlatformServiceKeyGuard } from './platform-service-key.guard';
import { ErpOwnerInviteService } from './erp-owner-invite.service';
import {
  ErpOwnerInviteController,
  ErpSetPasswordController,
  PlatformTenantsController,
} from './platform-tenants.controller';
import { PlatformTenantsService } from './platform-tenants.service';
import { TENANCY_CONFIG, loadTenancyConfig } from './tenancy.config';
import { TenantCheckInterceptor } from './tenant-check.interceptor';
import { TenantRegistryService } from './tenant-registry.service';

/**
 * Tenancy (WP3a): the ERP's registry of institutes and branches, the optional tenant check, and the internal endpoint
 * that fills the registry. Everything is OFF unless configured (see README.md); with the defaults the only visible
 * change to the ERP is two empty tables.
 */
@Module({
  controllers: [
    PlatformTenantsController,
    ErpOwnerInviteController,
    ErpSetPasswordController,
  ],
  providers: [
    { provide: TENANCY_CONFIG, useFactory: () => loadTenancyConfig() },
    TenantRegistryService,
    PlatformTenantsService,
    ErpOwnerInviteService,
    PlatformServiceKeyGuard,
    { provide: APP_INTERCEPTOR, useClass: TenantCheckInterceptor },
  ],
  exports: [TenantRegistryService],
})
export class TenancyModule {}
