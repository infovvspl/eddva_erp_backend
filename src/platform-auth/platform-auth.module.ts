import { SyncedModulesService } from './synced-modules.service';
import { Global, Logger, Module } from '@nestjs/common';
import { PlatformSampleController } from './sample.controller';
import { SUPER_ADMIN_CONFIG, loadSuperAdminConfig } from './super-admin/super-admin.config';
import type { SuperAdminConfig } from './super-admin/super-admin.config';
import { SuperAdminController } from './super-admin/super-admin.controller';
import { SUPER_ADMIN_VERIFIER, SuperAdminGuard } from './super-admin/super-admin.guard';
import { SuperAdminKeyStore, SuperAdminVerifier } from './super-admin/super-admin-keys';
import { BranchWriteGate } from './branch-write-gate';
import { PLATFORM_AUTH_CONFIG, loadPlatformAuthConfig } from './platform-auth.config';
import type { PlatformAuthConfig } from './platform-auth.config';
import { PlatformTenantResolver } from './platform-tenant.resolver';
import { PLATFORM_TOKEN_VERIFIER, PlatformTokenGuard } from './platform-token.guard';
import { PlatformTokenVerifier } from './platform-token.verifier';

/**
 * Platform tokens (WP3b): an additional way in, beside the existing logins, behind PLATFORM_TOKEN_ENABLED (off by default).
 * Off: nothing is fetched or verified, and the only visible change is a sample route that answers 404. See README.md.
 *
 * Global so a module's controllers can use PlatformTokenGuard / PlatformOrLegacyGuard without importing it.
 * Configuration errors stop the application at start-up (the factory throws).
 */
@Global()
@Module({
  controllers: [PlatformSampleController, SuperAdminController],
  providers: [
    SyncedModulesService,
    {
      provide: PLATFORM_AUTH_CONFIG,
      useFactory: (): PlatformAuthConfig => {
        const config = loadPlatformAuthConfig();
        const logger = new Logger('PlatformAuth');
        for (const warning of config.warnings) logger.warn(warning);
        if (config.enabled) logger.log(`platform tokens ENABLED (issuer ${config.issuer})`);
        return config;
      },
    },
    {
      provide: PLATFORM_TOKEN_VERIFIER,
      inject: [PLATFORM_AUTH_CONFIG],
      useFactory: (config: PlatformAuthConfig) => (config.enabled ? PlatformTokenVerifier.fromConfig({ jwksUrl: config.jwksUrl!, issuer: config.issuer! }) : null),
    },
    {
      provide: SUPER_ADMIN_CONFIG,
      useFactory: (): SuperAdminConfig => {
        const config = loadSuperAdminConfig();
        const logger = new Logger('SuperAdmin');
        for (const warning of config.warnings) logger.warn(warning);
        if (config.enabled) logger.log(`Super Admin endpoints ENABLED (issuer ${config.issuer})`);
        return config;
      },
    },
    {
      provide: SUPER_ADMIN_VERIFIER,
      inject: [SUPER_ADMIN_CONFIG],
      useFactory: (config: SuperAdminConfig) => (config.enabled ? new SuperAdminVerifier(config.issuer!, 'erp', new SuperAdminKeyStore(config.jwksUrl!)) : null),
    },
    SuperAdminGuard,
    PlatformTenantResolver,
    BranchWriteGate,
    PlatformTokenGuard,
  ],
  exports: [PLATFORM_AUTH_CONFIG, PLATFORM_TOKEN_VERIFIER, PlatformTenantResolver, BranchWriteGate, PlatformTokenGuard, SyncedModulesService],
})
export class PlatformAuthModule {}
