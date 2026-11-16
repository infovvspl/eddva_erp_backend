import { EnforcedScope, Grant } from './authorize';
import { ResolvedBranch } from './platform-tenant.resolver';

/**
 * What the platform-token guard leaves on the request (`request.platformAccess`) for the handler and for scopeFilter().
 * It is built only after the token, the tenant and the permission were all checked.
 */
export interface PlatformAccess {
  /** The token's `sub`: `lms_coaching:<uuid>`, `lms_school:<uuid>` or `erp:<id>`. Stored in created_by for rows this user makes. */
  userRef: string;
  /** The ERP institute (from the registry, not the token): every data table is scoped by it. */
  instituteId: string;
  /** erp_tenants.id */
  tenantId: string;
  platformTenantId: string;
  edition: 'SCHOOL' | 'COACHING';
  mods: readonly string[];
  /** The token's grants, exactly as issued: one per branch group, never merged. */
  grants: readonly Grant[];
  /** The permission key the route asked for, and the widest scope the token gives for it where the request landed. */
  key: string;
  effectiveScope: EnforcedScope;
  /** The branch the request named, as the ERP knows it; null when the request names none. */
  branch: ResolvedBranch | null;
  /** platform branch id -> ERP branch (as cached for this tenant). */
  branches: ReadonlyMap<string, ResolvedBranch>;
}

/** What a `*User`-named request property must look like for the WP3a tenant check: an object carrying `instituteId`. */
export interface PlatformUser {
  userRef: string;
  instituteId: string;
  platformTenantId: string;
}

export const PLATFORM_ACCESS_PROPERTY = 'platformAccess';
export const PLATFORM_USER_PROPERTY = 'platformUser';
