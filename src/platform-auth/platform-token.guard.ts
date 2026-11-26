import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { authorize, authorizeAnyBranch } from './authorize';
import { BranchWriteGate, isWrite } from './branch-write-gate';
import { PLATFORM_AUTH_CONFIG } from './platform-auth.config';
import type { PlatformAuthConfig } from './platform-auth.config';
import { PLATFORM_ACCESS_PROPERTY, PLATFORM_USER_PROPERTY, PlatformAccess, PlatformUser } from './platform-access';
import { PlatformKeysUnavailableError, PlatformTokenError, PlatformTokenVerifier } from './platform-token.verifier';
import { SyncedModulesService } from './synced-modules.service';
import { PlatformTenantResolver, PlatformTenantUnavailableError, ResolvedBranch } from './platform-tenant.resolver';
import { BranchSource, PLATFORM_PERMISSION_METADATA, PlatformPermissionRequirement } from './require-platform-permission';

/** The verifier is provided as `null` while the flag is off. */
export const PLATFORM_TOKEN_VERIFIER = Symbol('PLATFORM_TOKEN_VERIFIER');

export const bearerTokenOf = (request: { headers?: Record<string, unknown> }): string | null => {
  const header = request.headers?.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match ? match[1] : null;
};

/**
 * Lets a platform token (RS256, from the platform) into a route that declared `@RequirePlatformPermission`.
 *
 * In order, and every refusal is final:
 *   1. flag off                         404 (the route does not exist for platform tokens)
 *   2. no/invalid token                 401 UNAUTHENTICATED (bad signature, wrong issuer or audience, expired, unknown kid or ver, ...)
 *      platform keys unreachable        503 PLATFORM_UNAVAILABLE
 *   3. tid not in erp_tenants           403 TENANT_NOT_REGISTERED   (registry unreadable: 503 TENANT_CHECK_UNAVAILABLE)
 *      tenant SUSPENDED                 403 TENANT_SUSPENDED        (ACTIVE and TRIAL are fine)
 *   4. route has no decorator           403 PERMISSION_DENIED
 *   5. module of the key not in `mods`  403 MODULE_NOT_LICENSED     (also for `*:all`: wildcards are limited by mods)
 *      no grant gives the key and scope 403 PERMISSION_DENIED
 *   6. the request names a branch the ERP does not know (but the grant covers) 404 NOT_FOUND
 *   7. a write into a CLOSED branch     422 BRANCH_CLOSED          (status read fresh from the database)
 *
 * On success it sets `request.platformUser` (a `*User` property, so the WP3a tenant check applies to it as to every other
 * login) and `request.platformAccess` (what scopeFilter() reads). The institute always comes from the registry, never the token.
 */
@Injectable()
export class PlatformTokenGuard implements CanActivate {
  private readonly logger = new Logger(PlatformTokenGuard.name);

  constructor(
    @Inject(PLATFORM_AUTH_CONFIG) private readonly config: PlatformAuthConfig,
    @Inject(PLATFORM_TOKEN_VERIFIER) private readonly verifier: PlatformTokenVerifier | null,
    private readonly tenants: PlatformTenantResolver,
    private readonly branchGate: BranchWriteGate,
    private readonly reflector: Reflector,
    @Optional() private readonly synced?: SyncedModulesService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.config.enabled || !this.verifier) throw new NotFoundException();

    const request = context.switchToHttp().getRequest();
    const token = bearerTokenOf(request);
    if (!token) throw new UnauthorizedException({ message: 'A bearer token is required.', error: 'UNAUTHENTICATED' });

    const claims = await this.verify(token);
    const tenant = await this.resolveTenant(claims.tid);

    const requirement = this.reflector.getAllAndOverride<PlatformPermissionRequirement | undefined>(PLATFORM_PERMISSION_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requirement) {
      throw new ForbiddenException({ message: 'This route is not open to platform tokens.', error: 'PERMISSION_DENIED' });
    }

    // The platform is the single master for modules: the token's erp.* modules are only a snapshot from when it was minted. When
    // the ERP has a synced copy for this institute, that copy decides the erp.* modules (on every request), so a switch applies to
    // tokens already handed out, within seconds, both ways. Other modules (lms.*) stay as the token says.
    const synced = this.synced ? await this.synced.forInstitute(tenant.instituteId) : null;
    const effective = synced ? { ...claims, mods: [...claims.mods.filter((m) => !m.startsWith('erp.')), ...synced] } : claims;

    const platformBranchId = this.branchNamedBy(request, requirement.branchFrom);
    const requiredScope = requirement.scope ?? 'own';
    const decision =
      platformBranchId === null && requirement.anyBranch
        ? authorizeAnyBranch(effective, { key: requirement.key, requiredScope })
        : authorize(effective, { key: requirement.key, requiredScope, branchId: platformBranchId });
    if (!decision.allowed) {
      throw new ForbiddenException({
        message: decision.code === 'MODULE_NOT_LICENSED' ? 'This institute does not have the module for this action.' : 'You do not have permission for this action.',
        error: decision.code,
      });
    }

    let branch: ResolvedBranch | null = null;
    if (platformBranchId !== null) {
      branch = tenant.branches.get(platformBranchId) ?? null;
      if (!branch) throw new NotFoundException({ message: 'Branch not found.', error: 'NOT_FOUND' });
      if (isWrite(request.method)) await this.assertWritable(branch.id);
    }

    const access: PlatformAccess = {
      userRef: claims.sub,
      instituteId: tenant.instituteId,
      tenantId: tenant.id,
      platformTenantId: claims.tid,
      edition: claims.edition,
      mods: effective.mods,
      grants: claims.grants,
      key: requirement.key,
      effectiveScope: decision.effectiveScope,
      branch,
      branches: tenant.branches,
    };
    const user: PlatformUser = { userRef: claims.sub, instituteId: tenant.instituteId, platformTenantId: claims.tid };
    request[PLATFORM_ACCESS_PROPERTY] = access;
    request[PLATFORM_USER_PROPERTY] = user;
    return true;
  }

  private async verify(token: string) {
    try {
      return await this.verifier!.verify(token);
    } catch (e) {
      if (e instanceof PlatformTokenError) {
        this.logger.debug(e.message);
        throw new UnauthorizedException({ message: 'Invalid or expired token.', error: 'UNAUTHENTICATED' });
      }
      if (e instanceof PlatformKeysUnavailableError) {
        this.logger.warn(e.message);
        throw new ServiceUnavailableException({ message: 'Platform keys are temporarily unavailable.', error: 'PLATFORM_UNAVAILABLE' });
      }
      throw e;
    }
  }

  private async resolveTenant(platformTenantId: string) {
    let tenant;
    try {
      tenant = await this.tenants.resolve(platformTenantId);
    } catch (e) {
      if (!(e instanceof PlatformTenantUnavailableError)) throw e;
      this.logger.warn(e.message);
      throw new ServiceUnavailableException({ message: 'Institute check is temporarily unavailable.', error: 'TENANT_CHECK_UNAVAILABLE' });
    }
    if (!tenant) throw new ForbiddenException({ message: 'This institute is not registered for ERP access.', error: 'TENANT_NOT_REGISTERED' });
    if (tenant.status === 'SUSPENDED') throw new ForbiddenException({ message: 'This institute is suspended.', error: 'TENANT_SUSPENDED' });
    return tenant;
  }

  private async assertWritable(erpBranchId: string): Promise<void> {
    try {
      await this.branchGate.assertWritable(erpBranchId);
    } catch (e) {
      if (!(e instanceof PlatformTenantUnavailableError)) throw e;
      this.logger.warn(e.message);
      throw new ServiceUnavailableException({ message: 'Institute check is temporarily unavailable.', error: 'TENANT_CHECK_UNAVAILABLE' });
    }
  }

  /** The platform branch id the request names, or null when it names none. A value of the wrong type is a 400, never ignored. */
  private branchNamedBy(request: { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: Record<string, unknown> }, from?: BranchSource): string | null {
    if (!from) return null;
    const raw = from.param ? request.params?.[from.param] : from.query ? request.query?.[from.query] : from.body ? request.body?.[from.body] : undefined;
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string') throw new BadRequestException({ message: 'The branch must be a single id.', error: 'VALIDATION_FAILED' });
    return raw;
  }
}
