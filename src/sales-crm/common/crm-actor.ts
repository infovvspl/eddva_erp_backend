import { authorizeAnyBranch } from '../../platform-auth/authorize';
import { PLATFORM_ACCESS_PROPERTY, PlatformAccess } from '../../platform-auth/platform-access';
import { BranchReach, branchReachOf } from '../../platform-auth/scope-filter';
import type { CrmPlatformUser } from '../auth/crm-auth.service';

/**
 * Who is calling a Sales CRM route, in the one shape the services use. A module-login user is whatever they always were (a bound
 * salesperson is now kept to their branch, see CrmCoreService.visibility); a platform-token user is narrowed to their branches, and what
 * they create lands in a branch they may use. Same idea as the Attendance, Transport and Hostel actors.
 */
export interface CrmActor extends CrmPlatformUser {
  /** True for a platform token. */
  platform?: boolean;
  /** erp_tenants.id (platform tokens only): the tenant whose ERP branches this person reaches. */
  erpTenantId?: string;
  /** The ERP branches the person's grants reach for a permission key (default: the key of the route). Platform tokens only. */
  reach?: (key?: string) => BranchReach;
  /** Does the person hold this permission key, at any branch? Platform tokens only. */
  can?: (key: string) => boolean;
}

export function platformCrmActor(request: unknown): CrmActor {
  const access = (request as Record<string, unknown>)[PLATFORM_ACCESS_PROPERTY] as PlatformAccess;
  return {
    platform: true,
    eddva_user_id: access.userRef,
    institute_id: access.instituteId,
    erpTenantId: access.tenantId,
    user_name: access.userRef,
    user_role: 'platform',
    is_institute_admin: false,
    reach: (key) => branchReachOf(request, key),
    can: (key) => authorizeAnyBranch({ mods: access.mods, grants: access.grants }, { key, requiredScope: 'branch' }).allowed,
  };
}
