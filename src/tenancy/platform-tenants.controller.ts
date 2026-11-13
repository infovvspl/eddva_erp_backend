import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { PlatformServiceKeyGuard } from './platform-service-key.guard';
import { PlatformTenantDto } from './platform-tenants.dto';
import { PlatformTenantsService, UpsertTenantResult } from './platform-tenants.service';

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
}
