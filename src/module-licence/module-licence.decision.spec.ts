import { CatalogueResult, ModuleCatalogueUnavailableError } from './lms-module-catalogue.service';
import { LicenceInput, decideLicence } from './module-licence.decision';
import { PREFIX_RULES } from './module-map';

const list = (paths: string[], source: CatalogueResult['source'] = 'cache', ageMs = 1000): CatalogueResult => ({ paths: new Set(paths), source, ageMs });

const run = (over: Partial<LicenceInput> & { lms?: CatalogueResult | Error }) => {
  const { lms, ...rest } = over;
  const asked: string[] = [];
  const promise = decideLicence({
    path: '/api/hostel/rooms',
    identityPresent: true,
    instituteId: 'school-1',
    enabledPaths: async (id) => {
      asked.push(id);
      if (lms instanceof Error) throw lms;
      return lms ?? list(['/hostel']);
    },
    ...rest,
  });
  return { promise, asked };
};

describe('decideLicence: old-style logins (the LMS list)', () => {
  it('licensed: the institute has the module in the LMS list', async () => {
    const { promise, asked } = run({ lms: list(['/hostel', '/library']) });
    expect(await promise).toEqual({ allow: true, via: 'legacy', module: 'erp.hostel' });
    expect(asked).toEqual(['school-1']);
  });

  it('unlicensed: the module is not in the list, even though others are', async () => {
    expect(await run({ lms: list(['/library', '/canteen']) }).promise).toEqual({ allow: false, reason: 'not-licensed', module: 'erp.hostel' });
  });

  it('an empty list means nothing is enabled: refused', async () => {
    expect(await run({ lms: list([]) }).promise).toEqual({ allow: false, reason: 'not-licensed', module: 'erp.hostel' });
  });

  it('the list cannot be had: unavailable, never allowed', async () => {
    expect(await run({ lms: new ModuleCatalogueUnavailableError('down') }).promise).toEqual({ allow: false, reason: 'unavailable', module: 'erp.hostel' });
  });

  it('a stale list (LMS down, copy under 24 hours old) decides, and says how old it is', async () => {
    expect(await run({ lms: list(['/hostel'], 'stale', 3_600_000) }).promise).toEqual({ allow: true, via: 'legacy', module: 'erp.hostel', staleListAgeMs: 3_600_000 });
    expect(await run({ lms: list(['/library'], 'stale', 3_600_000) }).promise).toMatchObject({ allow: false, reason: 'not-licensed' });
  });

  it('an error that is not "unavailable" is not swallowed into an answer', async () => {
    await expect(run({ lms: new TypeError('a bug') }).promise).rejects.toThrow('a bug');
  });

  it.each(PREFIX_RULES.filter((r) => r.modules[0] !== 'erp.hr' && r.modules[0] !== 'erp.fees' && r.modules[0] !== 'erp.attendance' && r.modules[0] !== 'erp.sales').map((r) => [r.prefix, r.modules[0]] as const))(
    '%s is checked against the path the LMS stores for %s, and no other',
    async (prefix, module) => {
      const path = `/${prefix.replace(/^api\//, '')}`;
      expect(await run({ path: `/${prefix}/things`, lms: list([path]) }).promise).toMatchObject({ allow: true, via: 'legacy', module });
      expect(await run({ path: `/${prefix}/things`, lms: list(['/somewhere-else']) }).promise).toMatchObject({ allow: false, reason: 'not-licensed', module });
    },
  );

  it('under /api/admission an old-style login is checked against /admission (erp.sales has no legacy path)', async () => {
    expect(await run({ path: '/api/admission/enquiries', lms: list(['/admission']) }).promise).toMatchObject({ allow: true, module: 'erp.admission' });
    expect(await run({ path: '/api/admission/enquiries', lms: list(['/hostel']) }).promise).toMatchObject({ allow: false, module: 'erp.admission' });
  });
});

describe('decideLicence: erp.hr, erp.fees, erp.attendance and erp.sales (not in the LMS catalogue)', () => {
  it.each([
    ['/api/staff/members', 'erp.hr'],
    ['/api/student-fees/payments', 'erp.fees'],
    ['/api/attendance/students', 'erp.attendance'],
    ['/api/sales-crm/leads', 'erp.sales'],
  ])('an old-style login on %s is NOT gated, and the LMS is not even asked', async (path, module) => {
    const { promise, asked } = run({ path, lms: list([]) });
    expect(await promise).toEqual({ allow: true, via: 'legacy-unlisted', module });
    expect(asked).toEqual([]);
  });

  it('it stays allowed even when the LMS is down', async () => {
    expect(await run({ path: '/api/staff/me', lms: new ModuleCatalogueUnavailableError('down') }).promise).toMatchObject({ allow: true, via: 'legacy-unlisted' });
  });

  it.each([
    ['/api/staff/members', 'erp.hr'],
    ['/api/student-fees/payments', 'erp.fees'],
  ])('a platform token on %s ALWAYS needs %s in mods', async (path, module) => {
    expect(await run({ path, platformMods: ['erp.hostel', 'lms.core'] }).promise).toEqual({ allow: false, reason: 'not-licensed', module });
    expect(await run({ path, platformMods: [module] }).promise).toEqual({ allow: true, via: 'platform', module });
  });
});

describe('decideLicence: platform tokens (the token mods, no lookup)', () => {
  it('licensed: a module of the route is in mods; nothing is fetched', async () => {
    const { promise, asked } = run({ platformMods: ['erp.hostel'] });
    expect(await promise).toEqual({ allow: true, via: 'platform', module: 'erp.hostel' });
    expect(asked).toEqual([]);
  });

  it('unlicensed: mods has other modules but not this one', async () => {
    expect(await run({ platformMods: ['erp.library', 'erp.front_office'] }).promise).toEqual({ allow: false, reason: 'not-licensed', module: 'erp.hostel' });
  });

  it('empty mods: refused', async () => {
    expect(await run({ platformMods: [] }).promise).toMatchObject({ allow: false, reason: 'not-licensed' });
  });

  it('/api/admission accepts erp.admission OR erp.sales', async () => {
    const path = '/api/admission/leads';
    expect(await run({ path, platformMods: ['erp.admission'] }).promise).toMatchObject({ allow: true, module: 'erp.admission' });
    expect(await run({ path, platformMods: ['erp.sales'] }).promise).toMatchObject({ allow: true, module: 'erp.sales' });
    expect(await run({ path, platformMods: ['erp.front_office'] }).promise).toMatchObject({ allow: false });
  });

  it('a wildcard in the token does not matter here: only the `mods` list counts', async () => {
    expect(await run({ platformMods: ['*'] }).promise).toMatchObject({ allow: false });
  });

  it('a platform token wins over a user that also looks like an old-style login', async () => {
    expect(await run({ platformMods: ['erp.hostel'], identityPresent: true, instituteId: 'x', lms: list([]) }).promise).toMatchObject({ allow: true, via: 'platform' });
  });
});

describe('decideLicence: routes and users that are not checked', () => {
  it.each(['/api/auth/login', '/api/dashboard', '/api/users', '/api/platform/sample/departments', '/audit-logs', '/erp-modules/enabled', '/internal/platform/tenants', '/'])(
    'the exempt route %s is not checked, whoever calls it',
    async (path) => {
      const { promise, asked } = run({ path, lms: list([]) });
      expect(await promise).toEqual({ allow: true, via: 'exempt' });
      expect(asked).toEqual([]);
    },
  );

  it('a platform token with no modules still passes an exempt route', async () => {
    expect(await run({ path: '/api/platform/sample/departments', platformMods: [] }).promise).toEqual({ allow: true, via: 'exempt' });
  });

  it('nobody is signed in (login, SSO, public pages of a module): there is no institute to check', async () => {
    const { promise, asked } = run({ path: '/api/hostel/auth/sso', identityPresent: false, instituteId: null });
    expect(await promise).toEqual({ allow: true, via: 'no-identity' });
    expect(asked).toEqual([]);
  });

  it.each([null, undefined, ''])('a signed-in user with no institute (%p) is left to the services, which refuse it', async (instituteId) => {
    expect(await run({ instituteId }).promise).toEqual({ allow: true, via: 'no-institute' });
  });

  it('a route nobody classified is refused (fails closed) rather than allowed', async () => {
    expect(await run({ path: '/api/brand-new-module/things' }).promise).toEqual({ allow: false, reason: 'unmapped-route' });
    expect(await run({ path: '/api/brand-new-module/things', platformMods: ['erp.hostel'] }).promise).toEqual({ allow: false, reason: 'unmapped-route' });
  });
});

describe('decideLicence: the platform SYNCED module list decides (owner, 20 Nov 2026)', () => {
  const lmsNeverAsked = async () => {
    throw new Error('the LMS must not be asked for a synced institute');
  };
  const synced = (mods: string[] | null) => async () => (mods === null ? null : new Set(mods));
  const base = { identityPresent: true, instituteId: 'inst-1', enabledPaths: lmsNeverAsked };

  it('old-style login: allowed when the module is in the synced list, refused when not, without asking the LMS', async () => {
    expect(await decideLicence({ ...base, path: '/api/hostel/rooms', syncedModules: synced(['erp.hostel']) })).toEqual({ allow: true, via: 'synced', module: 'erp.hostel' });
    expect(await decideLicence({ ...base, path: '/api/hostel/rooms', syncedModules: synced(['erp.library']) })).toEqual({ allow: false, reason: 'not-licensed', module: 'erp.hostel' });
  });

  it('platform token: the synced list wins over the token (a switch applies to tokens already handed out)', async () => {
    const v = await decideLicence({ path: '/api/hostel/rooms', platformMods: ['erp.hostel'], identityPresent: false, instituteId: 'inst-1', enabledPaths: lmsNeverAsked, syncedModules: synced([]) });
    expect(v).toEqual({ allow: false, reason: 'not-licensed', module: 'erp.hostel' });
  });

  it('erp.hr and erp.fees are gated too for a synced institute (E6)', async () => {
    expect((await decideLicence({ ...base, path: '/api/staff/dashboard', syncedModules: synced([]) })).allow).toBe(false);
    expect((await decideLicence({ ...base, path: '/api/student-fees/classes', syncedModules: synced(['erp.fees']) })).allow).toBe(true);
  });

  it('an institute that was never synced keeps the old rules (null)', async () => {
    const v = await decideLicence({ path: '/api/hostel/rooms', identityPresent: true, instituteId: 'inst-1', enabledPaths: async () => ({ paths: new Set(['/hostel']), source: 'fresh' }) as never, syncedModules: synced(null) });
    expect(v).toEqual({ allow: true, via: 'legacy', module: 'erp.hostel' });
  });

  it('the synced list cannot be read (ERP database down): refused as unavailable, never allowed by guessing', async () => {
    const v = await decideLicence({ ...base, path: '/api/hostel/rooms', syncedModules: async () => { throw new Error('db down'); } });
    expect(v).toEqual({ allow: false, reason: 'unavailable', module: 'erp.hostel' });
  });

  it('exempt routes stay exempt', async () => {
    expect(await decideLicence({ ...base, path: '/api/auth/me', syncedModules: synced([]) })).toEqual({ allow: true, via: 'exempt' });
  });
  it('api/admission: an old-style login needs erp.admission itself (erp.sales on is not enough); a platform token may use either', async () => {
    expect((await decideLicence({ ...base, path: '/api/admission/applicants', syncedModules: synced(['erp.sales']) })).allow).toBe(false);
    expect((await decideLicence({ path: '/api/admission/applicants', platformMods: [], identityPresent: false, instituteId: 'inst-1', enabledPaths: lmsNeverAsked, syncedModules: synced(['erp.sales']) })).allow).toBe(true);
  });
});
