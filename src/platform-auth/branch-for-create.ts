import { UnprocessableEntityException } from '@nestjs/common';
import { grantScope } from './authorize';
import { PlatformAccess } from './platform-access';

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
