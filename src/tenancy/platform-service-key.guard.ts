import { CanActivate, ExecutionContext, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { TENANCY_CONFIG } from './tenancy.config';
import type { TenancyConfig } from './tenancy.config';

const digest = (value: string) => createHash('sha256').update(value).digest();

export const SERVICE_KEY_HEADER = 'x-service-key';

/**
 * Guards the endpoints eddva-platform (or the WP6 setup script) calls on the ERP.
 *
 * - With ERP_PLATFORM_SYNC off (the default) the endpoint does not exist: 404, before any key is looked at.
 * - Otherwise the caller must send PLATFORM_SERVICE_KEY in the x-service-key header. The comparison hashes both sides
 *   first, so it takes the same time whatever the guess, and with no key configured nothing can get in (fails closed).
 *
 * This is deliberately NOT INTERNAL_API_KEY: that key is what the ERP uses to call the LMS, and one secret should not
 * open doors in both directions. The platform-token work in WP3b may replace this guard.
 */
@Injectable()
export class PlatformServiceKeyGuard implements CanActivate {
  constructor(@Inject(TENANCY_CONFIG) private readonly config: TenancyConfig) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.config.platformSync) throw new NotFoundException();
    const expected = this.config.serviceKey;
    const provided = context.switchToHttp().getRequest().headers?.[SERVICE_KEY_HEADER];
    if (!expected || typeof provided !== 'string' || !timingSafeEqual(digest(expected), digest(provided))) {
      throw new UnauthorizedException('Invalid service key');
    }
    return true;
  }
}
