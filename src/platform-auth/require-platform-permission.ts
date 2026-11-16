import { SetMetadata } from '@nestjs/common';
import { EnforcedScope } from './authorize';

export const PLATFORM_PERMISSION_METADATA = 'platform-auth:permission';

/** Where a request names the branch it is about. The value is a PLATFORM branch id, the same ids the token's grants use. */
export interface BranchSource {
  param?: string;
  query?: string;
  body?: string;
}

export interface PlatformPermissionOptions {
  /** The scope the endpoint needs at least. Default `own`: the lowest, and the handler narrows with scopeFilter(). */
  scope?: EnforcedScope;
  /** Where the request names a branch. Leave out for a request that is not about one branch (a list). */
  branchFrom?: BranchSource;
  /**
   * A list route: it names no branch and the handler filters rows with scopeFilter(). The user needs the key in at least one of
   * their grants (any branch). Without this (and without branchFrom) a request names no branch, which is a tenant-level
   * action and needs a grant for "*". Ignored when branchFrom names a branch.
   */
  anyBranch?: boolean;
}

export interface PlatformPermissionRequirement extends PlatformPermissionOptions {
  key: string;
}

/**
 * Marks a route as open to platform tokens, and says which permission key it needs (a key from the contract's permissions.yaml).
 *
 * Named differently from the LMS `@RequirePermission` on purpose: the two never mix, and a grep for either finds only its own users.
 * A route WITHOUT this decorator is closed to platform tokens (403): a platform token reaches only the routes that asked for it.
 */
export const RequirePlatformPermission = (key: string, options: PlatformPermissionOptions = {}): MethodDecorator & ClassDecorator =>
  SetMetadata(PLATFORM_PERMISSION_METADATA, { key, ...options } satisfies PlatformPermissionRequirement);
