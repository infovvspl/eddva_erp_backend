import { authorizeAnyBranch } from '../../platform-auth/authorize';
import { branchForCreate } from '../../platform-auth/branch-for-create';
import { PLATFORM_ACCESS_PROPERTY, PlatformAccess } from '../../platform-auth/platform-access';
import type { ScopedModel } from '../../platform-auth/model-scope';
import { BranchReach, Where, branchReachOf, scopeFilter } from '../../platform-auth/scope-filter';
import type { AccountsPlatformUser } from '../auth/accounts-auth.service';

/**
 * Who is calling an Accounts route, in the one shape the services use. Same idea as the Front Office and Admission actors:
 * a module-login user is the whole institute exactly as before; a platform-token user is narrowed to their branches, and what they
 * create lands in their branch.
 */
export interface AccActor extends AccountsPlatformUser {
  /** True for a platform token. */
  platform?: boolean;
  /** The extra `where` for a read of this table. Absent for a module login. */
  scope?: (model: ScopedModel) => Where;
  /** The ERP branch id a new voucher lands in: the named branch, the user's only branch, or null (the whole institute). */
  createBranch?: () => string | null;
  /** Does the person hold this permission key (at any branch)? Platform tokens only. */
  can?: (key: string) => boolean;
  /** The branches the grants reach, for hand-written SQL. Platform tokens only. */
  reach?: () => BranchReach;
}

export function platformAccActor(request: unknown): AccActor {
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
    reach: () => branchReachOf(request),
  };
}

export const accScopeOf = (actor: AccActor | undefined, model: ScopedModel): Where => (actor?.scope ? actor.scope(model) : {});
export const accBranchOf = (actor: AccActor | undefined): string | null => (actor?.createBranch ? actor.createBranch() : null);

/**
 * The branch condition for a hand-written SQL query over `vouchers` (alias `v`), as text plus the values it needs, numbered from
 * `firstParam`. Empty for a module login and for a whole-institute grant (no restriction). A grant that reaches nothing gives FALSE.
 */
export function voucherBranchSql(actor: AccActor, firstParam: number): { sql: string; params: unknown[] } {
  if (!actor.reach) return { sql: '', params: [] };
  const reach = actor.reach();
  if (reach.everything) return { sql: '', params: [] };
  const parts: string[] = [];
  const params: unknown[] = [];
  if (reach.anyWithBranch) parts.push('v."branchId" IS NOT NULL');
  if (reach.branchIds.length > 0) {
    parts.push(`v."branchId" = ANY($${firstParam + params.length}::text[])`);
    params.push(reach.branchIds);
  }
  return { sql: ` AND (${parts.length > 0 ? parts.join(' OR ') : 'FALSE'})`, params };
}

/**
 * Do the account's own opening balances count? They belong to the institute, not to a branch, so only a caller who sees the whole
 * institute (a module login, or a grant of scope `all` on every branch) includes them. A branch's books start from zero.
 */
export function includesOpeningBalances(actor: AccActor): boolean {
  if (!actor.reach) return true;
  return actor.reach().everything;
}
