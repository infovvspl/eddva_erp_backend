import { PERMISSION_MODULES } from './contract/permission-modules';

/**
 * The check every verifier implements (eddva-contracts token/platform-token.md, "How a service decides"), and which records a
 * list shows. It is tested against the shared golden cases in token/authorize-vectors.json (a copy lives in contract/).
 *
 * Rules beyond the numbered steps, all from the contract:
 *  - `team` is reserved and never matched: an entry with that scope grants nothing.
 *  - A record that belongs to no branch is reached only by `all` in a grant for "*". `own` and `branch` never reach it.
 *  - Wildcards (`*:all`, `<prefix>.*:scope`) are limited by the token's `mods`: the key's module must be `platform` or bought.
 *  - Ownership of a record for `own` is NOT decided here (step 5 is the service's own check); scopeFilter() does it in lists.
 */
export type Scope = 'own' | 'team' | 'branch' | 'all';
export type EnforcedScope = 'own' | 'branch' | 'all';

export interface Grant {
  b: string[];
  p: string[];
}

export interface AuthorizeToken {
  /** Enabled purchasable modules (the always-on "platform" module is implicit). */
  mods: readonly string[];
  grants: readonly Grant[];
}

export type DenyCode = 'PERMISSION_DENIED' | 'MODULE_NOT_LICENSED';

export type AuthorizeResult = { allowed: true; effectiveScope: EnforcedScope } | { allowed: false; code: DenyCode };

const RANK: Record<EnforcedScope, number> = { own: 0, branch: 1, all: 2 };
export const isEnforcedScope = (value: string): value is EnforcedScope => value === 'own' || value === 'branch' || value === 'all';

/** Splits "key:scope" at the LAST colon. */
export function splitEntry(entry: string): { keyPart: string; scope: string } {
  const i = entry.lastIndexOf(':');
  return { keyPart: entry.slice(0, i), scope: entry.slice(i + 1) };
}

/** Does a token entry's key part (exact, "*" or "prefix.*") cover this key? */
export function covers(keyPart: string, key: string): boolean {
  if (keyPart === key || keyPart === '*') return true;
  return keyPart.endsWith('.*') && key.startsWith(keyPart.slice(0, -1));
}

/** The widest ENFORCED scope this grant gives for the key (`team` and anything unknown are skipped). */
export function grantScope(grant: Grant, key: string): EnforcedScope | undefined {
  let widest: EnforcedScope | undefined;
  for (const entry of grant.p) {
    const { keyPart, scope } = splitEntry(entry);
    if (!isEnforcedScope(scope) || !covers(keyPart, key)) continue;
    if (widest === undefined || RANK[scope] > RANK[widest]) widest = scope;
  }
  return widest;
}

export const moduleOfKey = (key: string): string | undefined => PERMISSION_MODULES[key]?.module;

/** Step 1 of the contract: a key of a module that is neither `platform` nor bought is MODULE_NOT_LICENSED. */
export function moduleGate(mods: readonly string[], key: string): { ok: true } | { ok: false; code: DenyCode } {
  const module = moduleOfKey(key);
  if (module === undefined) return { ok: false, code: 'PERMISSION_DENIED' }; // a key nobody defined
  if (module !== 'platform' && !mods.includes(module)) return { ok: false, code: 'MODULE_NOT_LICENSED' };
  return { ok: true };
}

/** authorize(token, key, requiredScope, branchId | null), steps 1 to 4. Branch ids are PLATFORM branch ids, as in the token. */
export function authorize(token: AuthorizeToken, request: { key: string; requiredScope: EnforcedScope; branchId: string | null }): AuthorizeResult {
  const gate = moduleGate(token.mods, request.key);
  if (!gate.ok) return { allowed: false, code: gate.code };

  const kept = token.grants.filter((g) => (request.branchId === null ? g.b.includes('*') : g.b.includes('*') || g.b.includes(request.branchId!)));
  let effective: EnforcedScope | undefined;
  for (const g of kept) {
    const s = grantScope(g, request.key);
    if (s !== undefined && (effective === undefined || RANK[s] > RANK[effective])) effective = s;
  }
  if (effective === undefined || RANK[effective] < RANK[request.requiredScope]) return { allowed: false, code: 'PERMISSION_DENIED' };
  return { allowed: true, effectiveScope: effective };
}

/**
 * For a LIST route: the request names no branch, and the handler narrows the rows with scopeFilter(). The user may call it if
 * ANY of their grants gives the key at the required scope or wider (module check first, as always). Which rows they then see
 * is scopeFilter's job, grant by grant. Compare authorize() with branchId null, which means a tenant-level action and so needs
 * a grant for "*".
 */
export function authorizeAnyBranch(token: AuthorizeToken, request: { key: string; requiredScope: EnforcedScope }): AuthorizeResult {
  const gate = moduleGate(token.mods, request.key);
  if (!gate.ok) return { allowed: false, code: gate.code };
  let effective: EnforcedScope | undefined;
  for (const g of token.grants) {
    const s = grantScope(g, request.key);
    if (s !== undefined && (effective === undefined || RANK[s] > RANK[effective])) effective = s;
  }
  if (effective === undefined || RANK[effective] < RANK[request.requiredScope]) return { allowed: false, code: 'PERMISSION_DENIED' };
  return { allowed: true, effectiveScope: effective };
}

export interface ListRecord {
  id: string;
  branchId: string | null;
  createdBy?: string | null;
  assignedTo?: string | null;
}

/** Which of these records may the user see in a list (the same rules scopeFilter() turns into a where-clause). */
export function visibleRecords(token: AuthorizeToken, sub: string, key: string, records: readonly ListRecord[]): string[] {
  if (!moduleGate(token.mods, key).ok) return [];
  const sees = (r: ListRecord): boolean =>
    token.grants.some((g) => {
      const scope = grantScope(g, key);
      if (scope === undefined) return false;
      const everyBranch = g.b.includes('*');
      const inBranches = r.branchId === null ? everyBranch && scope === 'all' : everyBranch || g.b.includes(r.branchId);
      if (!inBranches) return false;
      return scope === 'own' ? r.createdBy === sub || r.assignedTo === sub : true;
    });
  return records.filter(sees).map((r) => r.id);
}
