import { authorizeAnyBranch } from '../../platform-auth/authorize';
import { branchForCreate } from '../../platform-auth/branch-for-create';
import { PLATFORM_ACCESS_PROPERTY, PlatformAccess } from '../../platform-auth/platform-access';
import type { ScopedModel } from '../../platform-auth/model-scope';
import { Where, scopeFilter } from '../../platform-auth/scope-filter';
import type { HostelPlatformUser } from '../auth/hostel-auth.service';

/**
 * Who is calling a Hostel route, in the one shape the services use. Same idea as the other modules' actors: a module-login user is the
 * whole institute exactly as before; a platform-token user is narrowed to their branches, and what they create lands in their branch.
 *
 * Branch-wise Hostel: a block, a resident and a complaint carry their own branch. Rooms and beds follow their block; allotments, transfer
 * requests, gate passes, attendance, visitors, mess attendance, discipline, invoices and payments follow their resident.
 */
export interface HoActor extends HostelPlatformUser {
  /** True for a platform token. */
  platform?: boolean;
  /** The extra `where` for a read of this table. Absent for a module login. */
  scope?: (model: ScopedModel) => Where;
  /** The ERP branch id a new block / resident / complaint lands in: the named branch, the user's only branch, or null (the whole institute). */
  createBranch?: () => string | null;
  /** Does the person hold this permission key (at any branch)? Platform tokens only. */
  can?: (key: string) => boolean;
}

/** Who a lookup is for: just an institute (as before, no branch filter) or an actor (institute plus their branches). */
export type HoWho = string | HoActor;
export const instituteOf = (who: HoWho): string => (typeof who === 'string' ? who : who.institute_id);
export const actorOf = (who: HoWho): HoActor | undefined => (typeof who === 'string' ? undefined : who);

export function platformHoActor(request: unknown): HoActor {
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

export const hoScopeOf = (who: HoWho | undefined, model: ScopedModel): Where => {
  const actor = who === undefined ? undefined : actorOf(who);
  return actor?.scope ? actor.scope(model) : {};
};
export const hoBranchOf = (who: HoWho | undefined): string | null => {
  const actor = who === undefined ? undefined : actorOf(who);
  return actor?.createBranch ? actor.createBranch() : null;
};
export const isBranchScoped = (who: HoWho | undefined): boolean => {
  const actor = who === undefined ? undefined : actorOf(who);
  return !!actor?.scope;
};

// ── the filter for each table, as a Prisma `where` on THAT table ({} for a module login: nothing is filtered) ──
export const blockScope = (who?: HoWho): Where => hoScopeOf(who, 'HostelBlock');
export const residentScope = (who?: HoWho): Where => hoScopeOf(who, 'HostelResident');
export const complaintScope = (who?: HoWho): Where => hoScopeOf(who, 'HostelComplaint');
/** A room: its block is in the caller's branches. */
export const roomScope = (who?: HoWho): Where => (isBranchScoped(who) ? { block: blockScope(who) } : {});
/** A bed: its room's block is in the caller's branches. */
export const bedScope = (who?: HoWho): Where => (isBranchScoped(who) ? { room: roomScope(who) } : {});
/** Anything that belongs to a resident (allotment, transfer request, gate pass, attendance, visitor log, mess attendance, discipline, invoice, payment). */
export const viaResident = (who?: HoWho): Where => (isBranchScoped(who) ? { resident: residentScope(who) } : {});
