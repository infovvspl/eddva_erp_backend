import { BusinessException } from './business-exception';
import { authorizeAnyBranch } from '../../platform-auth/authorize';
import { branchForCreate } from '../../platform-auth/branch-for-create';
import { PLATFORM_ACCESS_PROPERTY, PlatformAccess } from '../../platform-auth/platform-access';
import type { ScopedModel } from '../../platform-auth/model-scope';
import { Where, scopeFilter } from '../../platform-auth/scope-filter';
import type { AdmissionPlatformUser } from '../auth/admission-auth.service';

/**
 * Who is calling an Admission route, in the one shape the services use.
 *
 * - A module-login user (the existing Admission login): exactly as before. The whole institute, no branch filter, and what they
 *   create has no branch (NULL = the whole institute).
 * - A platform-token user: the institute comes from the registry, every read is narrowed by their grants (`scope`), what they
 *   create lands in their branch (`createBranch`), and `can` answers a yes/no for any permission key.
 *
 * The module's own role matrix (AdmissionDynamicRole) belongs to the module login; a platform user is never checked against it.
 */
export interface AdmActor extends AdmissionPlatformUser {
  /** True for a platform token. */
  platform?: boolean;
  /** The extra `where` for a read of this table. Absent for a module login (no branch filter, as before). */
  scope?: (model: ScopedModel) => Where;
  /** The ERP branch id a new record lands in: the named branch, the user's only branch, or null (the whole institute). */
  createBranch?: () => string | null;
  /** Does the person hold this permission key (at any branch)? Platform tokens only. */
  can?: (key: string) => boolean;
}

/** Builds the actor for a request that came in with a platform token. */
export function platformAdmActor(request: unknown): AdmActor {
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
export const admScopeOf = (actor: AdmActor | undefined, model: ScopedModel): Where => (actor?.scope ? actor.scope(model) : {});

/**
 * The branch a new record belongs to. The caller's own branch (named, or their only one) wins; a caller with a whole-institute
 * grant who named none inherits `inherit` (the branch of the enquiry or applicant the record grows out of); a module login keeps
 * what it always had (null, the whole institute).
 * A record cannot be filed under one branch while the thing it grows out of sits in another: that is a 422, never a silent move.
 */
export function admBranchOf(actor: AdmActor | undefined, inherit?: string | null): string | null {
  const own = actor?.createBranch ? actor.createBranch() : null;
  if (own && inherit && own !== inherit) {
    throw new BusinessException('BRANCH_MISMATCH', 'This record belongs to a different branch than the one you are working in.');
  }
  return own ?? inherit ?? null;
}
