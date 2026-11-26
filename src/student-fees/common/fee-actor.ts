import { branchForCreate } from '../../platform-auth/branch-for-create';
import { PLATFORM_ACCESS_PROPERTY, PlatformAccess } from '../../platform-auth/platform-access';
import { Where, scopeFilter } from '../../platform-auth/scope-filter';
import type { FeePlatformUser } from '../auth/student-fees-auth.service';

/**
 * Who is calling a Fees route, in the one shape the services use.
 *
 * - A module-login user (the existing Fees login): exactly as before. The whole institute, no branch filter, no branch on what they
 *   create (NULL = the whole institute).
 * - A platform-token user: the institute comes from the registry, every read is narrowed by their grants (`scope`), and what they
 *   create lands in their branch (`createBranch`).
 */
export { branchForCreate };
export type FeeScopedModel = 'FeeStudent' | 'FeePayment';

export interface FeeActor extends FeePlatformUser {
  /** True for a platform token. */
  platform?: boolean;
  /** The extra `where` for a read of this table. Absent for a module login (no branch filter, as before). */
  scope?: (model: FeeScopedModel) => Where;
  /** The ERP branch id a new student lands in: the named branch, the user's only branch, or null (the whole institute). */
  createBranch?: () => string | null;
}

/** Builds the actor for a request that came in with a platform token. */
export function platformFeeActor(request: unknown): FeeActor {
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
  };
}

/** The extra filter for a read: nothing for a module login, the grants' filter for a platform token. */
export const scopeOf = (actor: FeeActor, model: FeeScopedModel): Where => (actor.scope ? actor.scope(model) : {});
