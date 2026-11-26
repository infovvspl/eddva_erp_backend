import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { PlatformServiceKeyGuard } from './platform-service-key.guard';
import {
  ErpOwnerInvite,
  ErpOwnerInviteService,
} from './erp-owner-invite.service';
import {
  ErpOwnerInviteDto,
  ErpSetPasswordDto,
  PlatformTenantDto,
} from './platform-tenants.dto';
import {
  PlatformTenantsService,
  TenantSyncView,
  UpsertTenantResult,
} from './platform-tenants.service';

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
  async get(
    @Param('platformTenantId', new ParseUUIDPipe()) platformTenantId: string,
  ): Promise<TenantSyncView> {
    const view = await this.tenants.syncView(platformTenantId);
    if (!view) throw new NotFoundException('This tenant is not in the ERP');
    return view;
  }
}

/** Same prefix, key and switch as PlatformTenantsController (a separate class, so that one keeps its single dependency). */
@Controller('internal/platform/tenants')
@UseGuards(PlatformServiceKeyGuard)
export class ErpOwnerInviteController {
  constructor(private readonly invites: ErpOwnerInviteService) {}

  /**
   * Owner decision 23 Nov 2026 (contract inviteErpOwner): the owner's ERP admin account and a one-time set-password link
   * (72 h). Only adds. 404 while the ERP does not have the tenant; 409 for an e-mail of another institute's user.
   */
  @Post(':platformTenantId/owner-invite')
  @HttpCode(200)
  async ownerInvite(
    @Param('platformTenantId', new ParseUUIDPipe()) platformTenantId: string,
    @Body() dto: ErpOwnerInviteDto,
  ): Promise<ErpOwnerInvite> {
    const invite = await this.invites.invite(platformTenantId, dto);
    if (!invite) throw new NotFoundException('This tenant is not in the ERP');
    return invite;
  }
}

/**
 * The ERP web's set-password page (owner invite). Public on purpose: the one-time link IS the proof (only its SHA-256 is
 * stored; it works once and for 72 hours). Listed in README.md with the other open routes.
 */
@Controller('api/auth')
export class ErpSetPasswordController {
  constructor(private readonly invites: ErpOwnerInviteService) {}

  @Post('set-password')
  @HttpCode(200)
  setPassword(@Body() dto: ErpSetPasswordDto): Promise<{ message: string }> {
    return this.invites.setPassword(dto.token, dto.password);
  }
}
