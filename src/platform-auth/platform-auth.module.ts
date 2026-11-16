import { Global, Logger, Module } from '@nestjs/common';
import { PlatformSampleController } from './sample.controller';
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
  controllers: [PlatformSampleController],
  providers: [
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
    PlatformTenantResolver,
    BranchWriteGate,
    PlatformTokenGuard,
  ],
  exports: [PLATFORM_AUTH_CONFIG, PLATFORM_TOKEN_VERIFIER, PlatformTenantResolver, BranchWriteGate, PlatformTokenGuard],
})
export class PlatformAuthModule {}
