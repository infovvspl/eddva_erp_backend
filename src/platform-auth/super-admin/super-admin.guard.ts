import { CanActivate, ExecutionContext, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { SUPER_ADMIN_CONFIG } from './super-admin.config';
import type { SuperAdminConfig } from './super-admin.config';
import { SuperAdminKeysUnavailableError } from './super-admin-keys';
import type { SuperAdminVerifier } from './super-admin-keys';
import { SuperAdminClaims, SuperAdminTokenError, bearerToken } from './super-admin-token';

export const SUPER_ADMIN_VERIFIER = Symbol('SUPER_ADMIN_VERIFIER');
export const SUPER_ADMIN_PROPERTY = 'superAdmin';

/**
 * Guards the ERP's Super Admin endpoints (/api/platform/admin/**) and ONLY those. It accepts one thing: a Super Admin token
 * (version 2, aud=erp, signed by a Super Admin key). A user token (version 1, or a token signed by a user key) is refused here
 * (401), exactly as a Super Admin token is refused by PlatformTokenGuard on every other ERP route (wrong version, wrong key).
 *
 * ERP_SUPER_ADMIN_TOKEN off: the routes do not exist (404). Keys unavailable: 503 PLATFORM_UNAVAILABLE.
 */
@Injectable()
export class SuperAdminGuard implements CanActivate {
  private readonly logger = new Logger(SuperAdminGuard.name);

  constructor(
    @Inject(SUPER_ADMIN_CONFIG) private readonly config: SuperAdminConfig,
    @Inject(SUPER_ADMIN_VERIFIER) private readonly verifier: SuperAdminVerifier | null,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.config.enabled || !this.verifier) throw new NotFoundException();
    const request = context.switchToHttp().getRequest();
    const token = bearerToken(request.headers?.authorization);
    if (!token) throw new UnauthorizedException({ message: 'A bearer token is required.', error: 'UNAUTHENTICATED' });
    let claims: SuperAdminClaims;
    try {
      claims = await this.verifier.verify(token);
    } catch (e) {
      if (e instanceof SuperAdminTokenError) {
        this.logger.debug(e.message);
        throw new UnauthorizedException({ message: 'Invalid or expired token.', error: 'UNAUTHENTICATED' });
      }
      if (e instanceof SuperAdminKeysUnavailableError) {
        this.logger.warn(e.message);
        throw new ServiceUnavailableException({ message: 'Platform keys are temporarily unavailable.', error: 'PLATFORM_UNAVAILABLE' });
      }
      throw e;
    }
    request[SUPER_ADMIN_PROPERTY] = claims;
    return true;
  }
}
