import { ForbiddenException } from '@nestjs/common';
import { grantScope } from './authorize';
import { MODEL_SCOPES, ScopedModel } from './model-scope';
import { PLATFORM_ACCESS_PROPERTY, PlatformAccess } from './platform-access';

/** A Prisma `where` object. */
export type Where = Record<string, unknown>;

export function platformAccessOf(request: unknown): PlatformAccess {
  const access = (request as Record<string, unknown> | undefined)?.[PLATFORM_ACCESS_PROPERTY] as PlatformAccess | undefined;
  if (!access) {
    // Only reachable when a handler calls scopeFilter on a route the platform guard did not authorise: a programming error.
    throw new ForbiddenException({ message: 'This request was not authorised with a platform token.', error: 'PERMISSION_DENIED' });
  }
  return access;
}

/**
 * The records the caller may see, as a Prisma `where` for `model` (the same rules authorize() and the contract's list vectors use):
 *
 *   always   the institute from the registry is part of the filter.
 *   a grant  contributes ONE clause, and the clauses are OR-ed. Grants are never merged, so a Sales Executive in branch A who is
 *            also a Branch Admin in branch B sees branch B's rows in full and only their own rows in branch A.
 *   own      rows in the grant's branches AND owned by the caller (owner column = the caller's user reference).
 *   branch   rows in the grant's branches. `"*"` means every row that HAS a branch (`branch_id` not null).
 *   all      the same as branch for a grant that lists branches; for `"*"` the whole institute, rows with no branch included
 *            (the only way to reach them).
 *   team     reserved, ignored: it never contributes a clause.
 *
 * Platform branch ids are mapped to the ERP's own branch ids with the tenant's branch map; one the ERP does not know matches no
 * row. A grant that gives nothing for the route's key contributes nothing, and a table with no owner column cannot honour `own`,
 * so an `own` grant shows nothing there. If no clause is left, the filter matches no rows (an explicit empty `in`, see the note in the code: an empty OR does not do that inside an AND).
 */
export function scopeFilter(request: unknown, model: ScopedModel, key?: string): Where {
  const access = platformAccessOf(request);
  const layout = MODEL_SCOPES[model];
  if (!layout) throw new Error(`scopeFilter: no scope layout for model "${String(model)}"`);
  const permissionKey = key ?? access.key;

  const clauses: Where[] = [];
  for (const grant of access.grants) {
    const scope = grantScope(grant, permissionKey);
    if (scope === undefined) continue;

    const everyBranch = grant.b.includes('*');
    const branchClause: Where | null = everyBranch ? (scope === 'all' ? null : { [layout.branchField]: { not: null } }) : null;
    let branchIds: string[] = [];
    if (!everyBranch) {
      branchIds = grant.b.map((id) => access.branches.get(id)?.id).filter((id): id is string => id !== undefined);
      if (branchIds.length === 0) continue; // every branch of this grant is unknown to the ERP: it can match nothing
    }
    const inBranches: Where | null = everyBranch ? branchClause : { [layout.branchField]: { in: branchIds } };

    const parts: Where[] = inBranches ? [inBranches] : [];
    if (scope === 'own') {
      if (layout.ownerFields.length === 0) continue; // fails closed: this table has no owner column
      parts.push(layout.ownerFields.length === 1 ? { [layout.ownerFields[0]]: access.userRef } : { OR: layout.ownerFields.map((f) => ({ [f]: access.userRef })) });
    }
    clauses.push(parts.length === 0 ? {} : parts.length === 1 ? parts[0] : { AND: parts });
  }

  // No clause: match nothing. Not `{ OR: [] }`: Prisma ignores an empty OR nested inside an AND, so the whole institute would
  // come back. Only an empty `in` is reliably empty. scope-filter.db.spec.ts proves this against a real PostgreSQL.
  const grantsMatch: Where = clauses.length > 0 ? { OR: clauses } : { [layout.branchField]: { in: [] } };
  return { AND: [{ [layout.instituteField]: access.instituteId }, grantsMatch] };
}

/** The branches a caller's grants reach for a permission key, in the shape a raw SQL report needs (see `branchCondition`). */
export interface BranchReach {
  /** A grant with scope `all` on "*": the whole institute, rows with no branch included. */
  everything: boolean;
  /** A grant on "*" at scope `branch`: every row that HAS a branch. */
  anyWithBranch: boolean;
  /** ERP branch ids named by the other grants. */
  branchIds: string[];
}

/**
 * The same rules as scopeFilter(), for code that cannot use a Prisma `where` (hand-written SQL). The `own` scope is ignored here
 * (it fails closed): use it only for keys whose scopes are `branch` and `all`.
 */
export function branchReachOf(request: unknown, key?: string): BranchReach {
  const access = platformAccessOf(request);
  const permissionKey = key ?? access.key;
  const reach: BranchReach = { everything: false, anyWithBranch: false, branchIds: [] };
  const ids = new Set<string>();
  for (const grant of access.grants) {
    const scope = grantScope(grant, permissionKey);
    if (scope === undefined || scope === 'own') continue;
    if (grant.b.includes('*')) {
      if (scope === 'all') reach.everything = true;
      else reach.anyWithBranch = true;
      continue;
    }
    for (const platformId of grant.b) {
      const erp = access.branches.get(platformId);
      if (erp) ids.add(erp.id);
    }
  }
  reach.branchIds = [...ids];
  return reach;
}
