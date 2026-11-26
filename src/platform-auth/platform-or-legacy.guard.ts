import { CanActivate, ExecutionContext, Inject, Injectable, Logger, Type, UnauthorizedException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { decodeProtectedHeader } from 'jose';
import { Observable, isObservable, lastValueFrom } from 'rxjs';
import { PLATFORM_AUTH_CONFIG } from './platform-auth.config';
import type { PlatformAuthConfig } from './platform-auth.config';
import { PlatformTokenGuard, bearerTokenOf } from './platform-token.guard';

/** Algorithms the existing logins use (shared-secret HMAC). They are the legacy path's business only. */
const LEGACY_ALGORITHMS = new Set(['HS256', 'HS384', 'HS512']);

export type TokenPath = 'legacy' | 'platform' | 'reject';

/**
 * Which path a request takes. Decided by the token's own `alg` header and nothing else:
 *   flag off, or no bearer token  legacy (exactly today's behaviour, today's messages)
 *   RS256                         platform
 *   HS256 / HS384 / HS512         legacy
 *   anything else (none, RS512, ES256, a malformed header, ...)  reject: it reaches neither path
 */
export function pathFor(enabled: boolean, authorization: string | undefined): TokenPath {
  if (!enabled) return 'legacy';
  const token = bearerTokenOf({ headers: { authorization } });
  if (!token) return 'legacy';
  let alg: string | undefined;
  try {
    alg = decodeProtectedHeader(token).alg;
  } catch {
    return 'reject';
  }
  if (alg === 'RS256') return 'platform';
  if (alg && LEGACY_ALGORITHMS.has(alg)) return 'legacy';
  return 'reject';
}

async function settle(result: boolean | Promise<boolean> | Observable<boolean>): Promise<boolean> {
  return isObservable(result) ? lastValueFrom(result) : result;
}

/**
 * One guard that accepts either of two kinds of token on a route: the module's existing login token (its guards, unchanged and
 * in their own order) or a platform token. Use it where `@UseGuards(JwtGuard, ViewOnlyGuard, PermissionsGuard)` stands today:
 *
 *     @UseGuards(PlatformOrLegacyGuard(FrontOfficeJwtGuard, FrontOfficeViewOnlyGuard, FrontOfficePermissionsGuard))
 *
 * The token's `alg` picks ONE path (see pathFor) and that path's verdict is final: a bad RS256 token is refused by the platform
 * verifier and never reaches the legacy guards; a bad HS256 token is refused by the legacy guards and never reaches the platform
 * verifier; an algorithm neither path uses is 401 without reaching either. A shared secret therefore can never produce a platform
 * identity, and a platform key can never produce a legacy one.
 *
 * With PLATFORM_TOKEN_ENABLED off the legacy guards run exactly as if this wrapper were not there.
 *
 * Not wired onto any existing controller in WP3b (see README.md); it is built and tested here so WP3d can do the wiring.
 */
/** Nest keys a guard by its class name, so each guard built here needs its own name (Nest's `mixin()` does this with a random id, which hides what the guard is). */
let guardCounter = 0;

export function PlatformOrLegacyGuard(...legacyGuards: Type<CanActivate>[]): Type<CanActivate> {
  @Injectable()
  class PlatformOrLegacyGuardMixin implements CanActivate {
    private readonly logger = new Logger('PlatformOrLegacyGuard');
    private legacy: CanActivate[] | undefined;

    constructor(
      @Inject(PLATFORM_AUTH_CONFIG) private readonly config: PlatformAuthConfig,
      private readonly moduleRef: ModuleRef,
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
      const request = context.switchToHttp().getRequest();
      const path = pathFor(this.config.enabled, request?.headers?.authorization);

      if (path === 'reject') {
        this.logger.debug('token algorithm is not accepted by either path');
        throw new UnauthorizedException({ message: 'Invalid or expired token.', error: 'UNAUTHENTICATED' });
      }
      if (path === 'platform') {
        return this.moduleRef.get(PlatformTokenGuard, { strict: false }).canActivate(context);
      }
      for (const guard of await this.legacyInstances()) {
        if (!(await settle(guard.canActivate(context) as boolean | Promise<boolean> | Observable<boolean>))) return false;
      }
      return true;
    }

    /** The module's own guards, built the way Nest builds them for @UseGuards, in the order given. */
    private async legacyInstances(): Promise<CanActivate[]> {
      this.legacy ??= await Promise.all(legacyGuards.map(async (g) => {
        // Prefer the instance Nest already manages (a provider); otherwise build one with this module's dependencies.
        try {
          return this.moduleRef.get(g, { strict: false });
        } catch {
          return (await this.moduleRef.create(g)) as CanActivate;
        }
      }));
      return this.legacy;
    }
  }
  Object.defineProperty(PlatformOrLegacyGuardMixin, 'name', { value: `PlatformOrLegacyGuardMixin_${++guardCounter}` });
  return PlatformOrLegacyGuardMixin;
}
