import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { identityOf, isUserProperty } from './request-institute';

/** The 15 module auth islands and the property each one's guard sets (verified against the guards below). */
const ISLANDS: Record<string, string> = {
  accounts: 'accountsUser',
  admission: 'admissionUser',
  alumni: 'alumniUser',
  attendance: 'attendanceUser',
  canteen: 'canteenUser',
  'front-office': 'frontOfficeUser',
  hostel: 'hostelUser',
  inventory: 'inventoryUser',
  library: 'libUser',
  'sales-crm': 'crmUser',
  'sales-purchase': 'salesPurchaseUser',
  sports: 'sportsUser',
  staff: 'staffUser',
  'student-fees': 'feeUser',
  transport: 'transportUser',
};

describe('identityOf', () => {
  it('no user on the request: null (an unauthenticated route)', () => {
    expect(identityOf({})).toBeNull();
    expect(identityOf({ headers: {}, body: {}, params: {}, query: {} })).toBeNull();
    expect(identityOf(null)).toBeNull();
    expect(identityOf(undefined)).toBeNull();
    expect(identityOf('x')).toBeNull();
  });

  it('reads the core guard user (request.user)', () => {
    expect(identityOf({ user: { id: 'u1', instituteId: 'school-1' } })).toEqual({ property: 'user', instituteId: 'school-1' });
  });

  it.each(Object.entries(ISLANDS))('reads the %s island (request.%s) with either spelling of the claim', (_module, property) => {
    expect(identityOf({ [property]: { instituteId: 'school-2' } })).toEqual({ property, instituteId: 'school-2' });
    expect(identityOf({ [property]: { institute_id: 'school-3' } })).toEqual({ property, instituteId: 'school-3' });
  });

  it('an authenticated user without an institute is reported as such (not as "no user")', () => {
    expect(identityOf({ user: { id: 'u1', instituteId: null } })).toEqual({ property: 'user', instituteId: null });
    expect(identityOf({ staffUser: { instituteId: '   ' } })).toEqual({ property: 'staffUser', instituteId: null });
  });

  it('ignores properties that are not a user, and non-objects', () => {
    expect(identityOf({ body: { instituteId: 'attacker' }, params: { instituteId: 'x' }, query: { institute_id: 'y' }, headers: {} })).toBeNull();
    expect(identityOf({ user: 'string', frontOfficeUser: null })).toBeNull();
  });

  it('never takes the institute from the body, the query or the headers (only from a guard-verified user)', () => {
    const r = identityOf({ body: { instituteId: 'evil' }, headers: { 'x-institute-id': 'evil' }, user: { id: 'u', instituteId: 'real' } });
    expect(r?.instituteId).toBe('real');
  });

  it('prefers a user that has an institute when several user properties exist', () => {
    expect(identityOf({ user: { id: 'u' }, admissionUser: { institute_id: 'school-9' } })).toEqual({ property: 'admissionUser', instituteId: 'school-9' });
  });
});

describe('isUserProperty', () => {
  it.each(['user', 'frontOfficeUser', 'libUser', 'feeUser'])('%s is a user property', (n) => expect(isUserProperty(n)).toBe(true));
  it.each(['body', 'params', 'headers', 'userId', 'users', 'User', 'currentuser', ''])('%p is not', (n) => expect(isUserProperty(n)).toBe(false));
});

describe('the auth islands keep to the convention the tenant check relies on', () => {
  const root = join(process.cwd(), 'src');
  const guards = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => {
      try {
        return readdirSync(join(root, d.name, 'auth'))
          .filter((f) => /-jwt\.guard\.ts$/.test(f))
          .map((f) => ({ module: d.name, file: join(root, d.name, 'auth', f) }));
      } catch {
        return [];
      }
    });

  it('finds the 15 module JWT guards', () => {
    expect(guards.map((g) => g.module).sort()).toEqual(Object.keys(ISLANDS).sort());
  });

  it.each(Object.entries(ISLANDS))('the %s guard sets request.%s with a name that identityOf recognises', (module, property) => {
    const guard = guards.find((g) => g.module === module)!;
    const source = readFileSync(guard.file, 'utf8');
    const set = [...source.matchAll(/req\.([A-Za-z]+)\s*=/g)].map((m) => m[1]);
    expect(set).toContain(property);
    for (const name of set) expect(isUserProperty(name)).toBe(true);
  });

  it('a new -jwt.guard.ts that sets a property outside the convention fails this test (so it cannot be skipped silently)', () => {
    for (const g of guards) {
      for (const m of readFileSync(g.file, 'utf8').matchAll(/req\.([A-Za-z]+)\s*=/g)) expect(isUserProperty(m[1])).toBe(true);
    }
  });
});
