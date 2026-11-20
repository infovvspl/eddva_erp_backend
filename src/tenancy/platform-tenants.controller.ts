import { Body, Controller, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { PlatformServiceKeyGuard } from './platform-service-key.guard';
import { PlatformTenantDto } from './platform-tenants.dto';
import { PlatformTenantsService, TenantSyncView, UpsertTenantResult } from './platform-tenants.service';

/**
 * Registers (or updates) a tenant and its branches in the ERP. Called with the service key by the platform provisioning
 * step or the WP6 setup script. Idempotent: calling it again with the same body changes nothing. The route does not
 * exist (404) unless ERP_PLATFORM_SYNC=true.
 */
@Controller('internal/platform/tenants')
@UseGuards(PlatformServiceKeyGuard)
export class PlatformTenantsController {
  constructor(private readonly tenants: PlatformTenantsService) {}

  @Post()
  @HttpCode(200)
  upsert(@Body() dto: PlatformTenantDto): Promise<UpsertTenantResult> {
    return this.tenants.upsert(dto);
  }

  /**
   * Read-only: what the ERP holds for a platform tenant (its synced module copy, when it was synced, its branches), for the
   * platform's "In the ERP" panel. 404 when the ERP does not have the tenant. Same key and same switch as the POST.
   */
  @Get(':platformTenantId')
  async get(@Param('platformTenantId', new ParseUUIDPipe()) platformTenantId: string): Promise<TenantSyncView> {
    const view = await this.tenants.syncView(platformTenantId);
    if (!view) throw new NotFoundException('This tenant is not in the ERP');
    return view;
  }
}
