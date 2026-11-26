import { UnprocessableEntityException } from '@nestjs/common';
import { authorizeAnyBranch } from '../../platform-auth/authorize';
import { branchForCreate } from '../../platform-auth/branch-for-create';
import { PLATFORM_ACCESS_PROPERTY, PlatformAccess } from '../../platform-auth/platform-access';
import type { ScopedModel } from '../../platform-auth/model-scope';
import { Where, scopeFilter } from '../../platform-auth/scope-filter';
import type { TransportPlatformUser } from '../auth/transport-auth.service';

/**
 * Who is calling a Transport route, in the one shape the services use. Same idea as the Front Office, Admission and Accounts actors:
 * a module-login user is the whole institute exactly as before; a platform-token user is narrowed to their branches, and what they
 * create lands in their branch.
 */
export interface TrActor extends TransportPlatformUser {
  /** True for a platform token. */
  platform?: boolean;
  /** The extra `where` for a read of this table. Absent for a module login. */
  scope?: (model: ScopedModel) => Where;
  /** The ERP branch id a new record lands in: the named branch, the user's only branch, or null (the whole institute). */
  createBranch?: () => string | null;
  /** Does the person hold this permission key (at any branch)? Platform tokens only. */
  can?: (key: string) => boolean;
}

export function platformTrActor(request: unknown): TrActor {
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

export const trScopeOf = (actor: TrActor | undefined, model: ScopedModel): Where => (actor?.scope ? actor.scope(model) : {});
export const trBranchOf = (actor: TrActor | undefined): string | null => (actor?.createBranch ? actor.createBranch() : null);

/**
 * Two records that are joined (a vehicle on a route, a driver on a vehicle, a passenger on a route) must sit in the same branch.
 * A caller who sees only one branch can never reach a record of another, so this only bites for a caller with a whole-institute grant;
 * a record with no branch (the whole institute, as before) can be joined with anything. A module login is never refused here.
 */
export function assertSameBranch(actor: TrActor | undefined, a: { branch_id: string | null }, b: { branch_id: string | null }): void {
  if (!actor?.platform) return;
  if (a.branch_id && b.branch_id && a.branch_id !== b.branch_id) {
    throw new UnprocessableEntityException({ message: 'These two belong to different branches and cannot be joined.', error: 'BRANCH_MISMATCH' });
  }
}
