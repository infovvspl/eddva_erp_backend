import { CallHandler, ExecutionContext, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { of } from 'rxjs';
import { CatalogueResult, LmsModuleCatalogue, ModuleCatalogueUnavailableError } from './lms-module-catalogue.service';
import { ModuleLicenceConfig, ModuleLicenceMode } from './module-licence.config';
import { ModuleLicenceInterceptor } from './module-licence.interceptor';

const list = (paths: string[], source: CatalogueResult['source'] = 'cache', ageMs = 0): CatalogueResult => ({ paths: new Set(paths), source, ageMs });

describe('ModuleLicenceInterceptor', () => {
  let answer: () => Promise<CatalogueResult>;
  let lookups: string[];

  const build = (mode: ModuleLicenceMode) => {
    const config: ModuleLicenceConfig = { mode, lms: { baseUrl: 'http://lms.test', key: 'k' }, warnings: [] };
    const catalogue = { enabledPaths: async (id: string) => { lookups.push(id); return answer(); } } as unknown as LmsModuleCatalogue;
    return new ModuleLicenceInterceptor(config, catalogue);
  };

  const call = async (interceptor: ModuleLicenceInterceptor, request: Record<string, unknown>) => {
    const context = { getType: () => 'http', switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
    let reached = false;
    const next: CallHandler = { handle: () => { reached = true; return of('handler-result'); } };
    try {
      await interceptor.intercept(context, next);
      return { reached, error: null as unknown };
    } catch (error) {
      return { reached, error };
    }
  };

  const legacy = (path: string, institute = 'school-1', method = 'GET') => ({ method, route: { path }, hostelUser: { institute_id: institute } });
  const platform = (path: string, mods: string[]) => ({ method: 'GET', route: { path }, platformUser: { instituteId: 'inst-erp-1' }, platformAccess: { instituteId: 'inst-erp-1', mods } });

  beforeEach(() => {
    lookups = [];
    answer = async () => list(['/hostel']);
  });

  describe('off (default)', () => {
    it('does nothing at all: no lookup, whatever the request', async () => {
      const i = build('off');
      answer = async () => { throw new Error('must not be called'); };
      for (const req of [legacy('/api/hostel/rooms'), legacy('/api/staff/members'), platform('/api/hostel/rooms', []), { method: 'GET', route: { path: '/api/unknown/x' } }]) {
        expect(await call(i, req)).toEqual({ reached: true, error: null });
      }
      expect(lookups).toEqual([]);
    });

    it('a non-http context is left alone in every mode', async () => {
      const i = build('enforce');
      const context = { getType: () => 'rpc' } as unknown as ExecutionContext;
      let reached = false;
      await i.intercept(context, { handle: () => { reached = true; return of(1); } });
      expect(reached).toBe(true);
    });
  });

  describe('enforce', () => {
    it('licensed: the handler runs', async () => {
      expect(await call(build('enforce'), legacy('/api/hostel/rooms'))).toEqual({ reached: true, error: null });
      expect(lookups).toEqual(['school-1']);
    });

    it('unlicensed: 403 MODULE_NOT_LICENSED naming the module, and the handler does not run', async () => {
      answer = async () => list(['/library']);
      const r = await call(build('enforce'), legacy('/api/hostel/rooms'));
      expect(r.reached).toBe(false);
      expect(r.error).toBeInstanceOf(ForbiddenException);
      expect((r.error as ForbiddenException).getResponse()).toEqual({ message: 'This institute does not have the ERP hostel module.', error: 'MODULE_NOT_LICENSED' });
    });

    it('the list cannot be had and nothing is cached: 503 MODULE_CHECK_UNAVAILABLE', async () => {
      answer = async () => { throw new ModuleCatalogueUnavailableError('down'); };
      const r = await call(build('enforce'), legacy('/api/hostel/rooms'));
      expect(r.reached).toBe(false);
      expect(r.error).toBeInstanceOf(ServiceUnavailableException);
      expect((r.error as ServiceUnavailableException).getResponse()).toMatchObject({ error: 'MODULE_CHECK_UNAVAILABLE' });
    });

    it('the LMS is down but a cached list exists: the cached list decides (allowed here), and it is counted as stale', async () => {
      answer = async () => list(['/hostel'], 'stale', 7_200_000);
      const i = build('enforce');
      expect(await call(i, legacy('/api/hostel/rooms'))).toEqual({ reached: true, error: null });
      expect(i.logSummary().staleList).toEqual({ 'stale-list|school-1|erp.hostel': 1 });
    });

    it('a stale list still refuses a module it does not contain', async () => {
      answer = async () => list(['/library'], 'stale', 7_200_000);
      expect((await call(build('enforce'), legacy('/api/hostel/rooms'))).error).toBeInstanceOf(ForbiddenException);
    });

    it('platform token: its mods decide, with no lookup', async () => {
      const i = build('enforce');
      expect(await call(i, platform('/api/hostel/rooms', ['erp.hostel']))).toEqual({ reached: true, error: null });
      const refused = await call(i, platform('/api/hostel/rooms', ['erp.library']));
      expect(refused.error).toBeInstanceOf(ForbiddenException);
      expect(lookups).toEqual([]);
    });

    it('erp.hr and erp.fees: an old-style request is allowed and counted, a platform token without the module is refused', async () => {
      const i = build('enforce');
      answer = async () => list([]);
      expect(await call(i, legacy('/api/staff/members', 'school-9'))).toEqual({ reached: true, error: null });
      expect(await call(i, legacy('/api/student-fees/payments', 'school-9'))).toEqual({ reached: true, error: null });
      expect((await call(i, platform('/api/staff/members', ['erp.hostel']))).error).toBeInstanceOf(ForbiddenException);
      expect(lookups).toEqual([]);
      expect(i.logSummary().unlistedUsage).toEqual({ 'legacy-unlisted|school-9|erp.hr': 1, 'legacy-unlisted|school-9|erp.fees': 1 });
    });

    it('login, SSO and other routes with nobody signed in pass without a lookup', async () => {
      const r = await call(build('enforce'), { method: 'GET', route: { path: '/api/hostel/auth/sso' } });
      expect(r).toEqual({ reached: true, error: null });
      expect(lookups).toEqual([]);
    });

    it('exempt routes pass for everyone', async () => {
      const i = build('enforce');
      answer = async () => list([]);
      expect((await call(i, legacy('/api/users'))).reached).toBe(true);
      expect((await call(i, platform('/api/platform/sample/departments', []))).reached).toBe(true);
    });

    it('a route nobody classified is refused as not licensed', async () => {
      const r = await call(build('enforce'), legacy('/api/brand-new-module/x'));
      expect(r.error).toBeInstanceOf(ForbiddenException);
      expect((r.error as ForbiddenException).getResponse()).toEqual({ message: 'This route is not part of a licensed module.', error: 'MODULE_NOT_LICENSED' });
    });

    it('works from the real request path when express gave no route pattern', async () => {
      answer = async () => list([]);
      const r = await call(build('enforce'), { method: 'GET', path: '/api/hostel/rooms', hostelUser: { institute_id: 'school-1' } });
      expect(r.error).toBeInstanceOf(ForbiddenException);
    });

    it('the institute is read from whichever login island set it (instituteId or institute_id)', async () => {
      const i = build('enforce');
      await call(i, { method: 'GET', route: { path: '/api/library/books' }, libUser: { instituteId: 'school-L' } });
      expect(lookups).toEqual(['school-L']);
    });
  });

  describe('log', () => {
    it('never refuses: what enforce would refuse is counted and the handler runs', async () => {
      answer = async () => list(['/library']);
      const i = build('log');
      expect(await call(i, legacy('/api/hostel/rooms', 'school-2'))).toEqual({ reached: true, error: null });
      expect(await call(i, legacy('/api/hostel/beds', 'school-2'))).toEqual({ reached: true, error: null });
      answer = async () => { throw new ModuleCatalogueUnavailableError('down'); };
      expect((await call(i, legacy('/api/library/books', 'school-3'))).reached).toBe(true);
      expect(i.logSummary().denied).toEqual({ 'not-licensed|school-2|erp.hostel': 2, 'unavailable|school-3|erp.library': 1 });
    });

    it('also counts platform tokens that would be refused, and unclassified routes', async () => {
      const i = build('log');
      expect((await call(i, platform('/api/hostel/rooms', []))).reached).toBe(true);
      expect((await call(i, legacy('/api/brand-new-module/x'))).reached).toBe(true);
      expect(i.logSummary().denied).toEqual({ 'not-licensed|inst-erp-1|erp.hostel': 1, 'unmapped-route|school-1|-': 1 });
    });

    it('reports erp.hr / erp.fees usage per institute (the schools that need assigning in the LMS)', async () => {
      const i = build('log');
      for (const inst of ['s1', 's1', 's2']) await call(i, legacy('/api/staff/members', inst));
      await call(i, legacy('/api/student-fees/payments', 's2'));
      expect(i.logSummary().unlistedUsage).toEqual({ 'legacy-unlisted|s1|erp.hr': 2, 'legacy-unlisted|s2|erp.hr': 1, 'legacy-unlisted|s2|erp.fees': 1 });
    });

    it('the summary resets after it is read', async () => {
      answer = async () => list([]);
      const i = build('log');
      await call(i, legacy('/api/hostel/rooms'));
      expect(Object.keys(i.logSummary().denied)).toHaveLength(1);
      expect(i.logSummary()).toEqual({ denied: {}, unlistedUsage: {}, staleList: {} });
    });

    it('a stale list is reported even in log mode', async () => {
      answer = async () => list(['/hostel'], 'stale', 600_000);
      const i = build('log');
      await call(i, legacy('/api/hostel/rooms'));
      expect(i.logSummary().staleList).toEqual({ 'stale-list|school-1|erp.hostel': 1 });
    });
  });
});
