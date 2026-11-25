import { authorizeAnyBranch } from '../../platform-auth/authorize';
import { branchForCreate } from '../../platform-auth/branch-for-create';
import { PLATFORM_ACCESS_PROPERTY, PlatformAccess } from '../../platform-auth/platform-access';
import type { ScopedModel } from '../../platform-auth/model-scope';
import { Where, scopeFilter } from '../../platform-auth/scope-filter';
import type { FrontOfficePlatformUser } from '../auth/front-office-auth.service';

/**
 * Who is calling a Front Office route, in the one shape the services use.
 *
 * - A module-login user (the existing Front Office login): exactly as before. The whole institute, no branch filter, and what they
 *   create has no branch (NULL = the whole institute).
 * - A platform-token user: the institute comes from the registry, every read is narrowed by their grants (`scope`), what they
 *   create lands in their branch (`createBranch`), and `can` answers a yes/no for any permission key (for private fields).
 *
 * The module's own department / assignment scoping (managers, department staff) is a separate, older layer that belongs to the
 * module login; a platform user is never one of those, so it leaves them alone and only the branch rules apply.
 */
export interface FoActor extends FrontOfficePlatformUser {
  /** True for a platform token. */
  platform?: boolean;
  /** The extra `where` for a read of this table. Absent for a module login (no branch filter, as before). */
  scope?: (model: ScopedModel) => Where;
  /** The ERP branch id a new record lands in: the named branch, the user's only branch, or null (the whole institute). */
  createBranch?: () => string | null;
  /** Does the person hold this permission key (at any branch)? Platform tokens only; false for a module login. */
  can?: (key: string) => boolean;
}

/** Builds the actor for a request that came in with a platform token. */
export function platformFoActor(request: unknown): FoActor {
  const access = (request as Record<string, unknown>)[PLATFORM_ACCESS_PROPERTY] as PlatformAccess;
  return {
    platform: true,
    eddva_user_id: access.userRef,
    institute_id: access.instituteId,
    user_name: access.userRef,
    user_role: 'platform',
    is_institute_admin: false,
    scope: (model) => scopeFilter(request, model),
    createBranch: () => branchForCreate(access),
    can: (key) => authorizeAnyBranch({ mods: access.mods, grants: access.grants }, { key, requiredScope: 'branch' }).allowed,
  };
}

/** The extra filter for a read: nothing for a module login, the grants' filter for a platform token. */
export const foScopeOf = (actor: FoActor | undefined, model: ScopedModel): Where => (actor?.scope ? actor.scope(model) : {});

/** The branch a record created by this actor belongs to (null for a module login and for a whole-institute grant). */
export const foBranchOf = (actor: FoActor | undefined): string | null => (actor?.createBranch ? actor.createBranch() : null);
