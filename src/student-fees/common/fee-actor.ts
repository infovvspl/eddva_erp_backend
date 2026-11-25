import { UnprocessableEntityException } from '@nestjs/common';
import { grantScope } from '../../platform-auth/authorize';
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
export type FeeScopedModel = 'FeeStudent' | 'FeePayment';

export interface FeeActor extends FeePlatformUser {
  /** True for a platform token. */
  platform?: boolean;
  /** The extra `where` for a read of this table. Absent for a module login (no branch filter, as before). */
  scope?: (model: FeeScopedModel) => Where;
  /** The ERP branch id a new student lands in: the named branch, the user's only branch, or null (the whole institute). */
  createBranch?: () => string | null;
}

const BRANCH_REQUIRED = () =>
  new UnprocessableEntityException({
    message: 'Say which branch this is for (branch_id): your role covers more than one branch.',
    error: 'BRANCH_REQUIRED',
  });

/**
 * The branch a NEW record lands in for a platform user.
 *   the request named one (the guard already checked the grant and that it is open)  that branch
 *   else a grant that reaches the whole institute with scope `all`                     none: the record belongs to the whole institute
 *   else exactly one branch across the user's grants for this key                      that branch
 *   else (several, or "every branch" at scope `branch`)                                422 BRANCH_REQUIRED: they must choose
 */
export function branchForCreate(access: PlatformAccess): string | null {
  if (access.branch) return access.branch.id;
  const ids = new Set<string>();
  let wholeInstitute = false;
  let everyBranchButNeedsOne = false;
  for (const grant of access.grants) {
    const scope = grantScope(grant, access.key);
    if (scope === undefined) continue;
    if (grant.b.includes('*')) {
      if (scope === 'all') wholeInstitute = true;
      else everyBranchButNeedsOne = true;
      continue;
    }
    for (const platformId of grant.b) {
      const erp = access.branches.get(platformId);
      if (erp) ids.add(erp.id);
    }
  }
  if (wholeInstitute) return null;
  if (!everyBranchButNeedsOne && ids.size === 1) return [...ids][0];
  throw BRANCH_REQUIRED();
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
