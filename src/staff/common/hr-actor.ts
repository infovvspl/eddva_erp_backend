import { branchForCreate } from '../../platform-auth/branch-for-create';
import { PLATFORM_ACCESS_PROPERTY, PlatformAccess } from '../../platform-auth/platform-access';
import { Where, scopeFilter } from '../../platform-auth/scope-filter';
import type { StaffPlatformUser } from '../auth/staff-auth.service';

/**
 * Who is calling a Staff / HR route, in the one shape the services use.
 *
 * - A module-login user (the existing Staff login, or a teacher's self-service session): exactly as before. The whole institute,
 *   no branch filter, and what they create has no branch (NULL = the whole institute).
 * - A platform-token user: the institute comes from the registry, every read is narrowed by their grants, and a staff member they
 *   create lands in their branch.
 *
 * Branch-wise rule: only `staff_members` carries a branch. Leave applications, leave balances, salary structures and payslips
 * belong to a staff member, so they are filtered THROUGH that staff member (`viaStaff`): one source of truth, and moving a staff
 * member to another branch moves their leave and pay records with them.
 */
export interface HrActor extends StaffPlatformUser {
  /** True for a platform token. */
  platform?: boolean;
  /** The extra `where` for a read of `staff_members`. Absent for a module login (no branch filter, as before). */
  scope?: () => Where;
  /** The ERP branch id a new staff member lands in: the named branch, the user's only branch, or null (the whole institute). */
  createBranch?: () => string | null;
}

/** Builds the actor for a request that came in with a platform token. */
export function platformHrActor(request: unknown): HrActor {
  const access = (request as Record<string, unknown>)[PLATFORM_ACCESS_PROPERTY] as PlatformAccess;
  return {
    platform: true,
    eddva_user_id: access.userRef,
    institute_id: access.instituteId,
    user_name: access.userRef,
    user_role: 'platform',
    is_institute_admin: false,
    scope: () => scopeFilter(request, 'StaffMember'),
    createBranch: () => branchForCreate(access),
  };
}

/** The extra filter for a read of `staff_members`: nothing for a module login, the grants' filter for a platform token. */
export const staffScopeOf = (actor: HrActor | undefined): Where => (actor?.scope ? actor.scope() : {});

/** The extra filter for a read of a table that hangs off a staff member (leave, salary, payslips): go through the staff member. */
export const viaStaff = (actor: HrActor | undefined): Where => {
  const scope = staffScopeOf(actor);
  return Object.keys(scope).length === 0 ? {} : { staff: { is: scope } };
};
