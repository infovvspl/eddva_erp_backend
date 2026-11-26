/**
 * Who is on this request, and which institute are they from.
 *
 * The ERP has no single "current user": the core guard puts the user on `request.user`, and each of the 13 module auth
 * islands (Front Office, Admission, Library, ...) puts its own verified token payload on its own property
 * (`frontOfficeUser`, `admissionUser`, `libUser`, ...). The convention every guard follows is: `user`, or a name that
 * ends in `User`. A test scans the guards so a new module cannot break that convention unnoticed.
 *
 * A request counts as authenticated only when one of those properties holds an object, which a guard sets only after the
 * token was verified. Routes with no such object (login, public pages, health) have no authenticated user and are
 * skipped by the tenant check on purpose (see README.md).
 */
export interface RequestIdentity {
  /** The request property that carried the user, for logs. */
  property: string;
  /** The institute of that user, or null when the user has none (global accounts). */
  instituteId: string | null;
}

export function isUserProperty(name: string): boolean {
  return name === 'user' || /^[a-z][A-Za-z]*User$/.test(name);
}

function instituteOf(user: Record<string, unknown>): string | null {
  // Tokens carry both spellings; the guards expose one or the other.
  for (const key of ['instituteId', 'institute_id']) {
    const v = user[key];
    if (typeof v === 'string' && v.trim() !== '') return v;
  }
  return null;
}

/** The authenticated identity of a request, or null when no guard has authenticated anybody. */
export function identityOf(request: unknown): RequestIdentity | null {
  if (!request || typeof request !== 'object') return null;
  let firstWithoutInstitute: RequestIdentity | null = null;
  for (const property of Object.keys(request as object)) {
    if (!isUserProperty(property)) continue;
    const value = (request as Record<string, unknown>)[property];
    if (!value || typeof value !== 'object') continue;
    const instituteId = instituteOf(value as Record<string, unknown>);
    if (instituteId) return { property, instituteId };
    firstWithoutInstitute ??= { property, instituteId: null };
  }
  return firstWithoutInstitute;
}
