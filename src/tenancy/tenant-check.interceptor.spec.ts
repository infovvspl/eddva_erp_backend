import { ForbiddenException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { TenancyConfig } from './tenancy.config';
import { TenantCheckInterceptor } from './tenant-check.interceptor';
import { TenantRegistryService, TenantRegistryUnavailableError, TenantVerdict } from './tenant-registry.service';

type Mode = TenancyConfig['tenantCheck'];

function setup(mode: Mode, verdicts: Record<string, TenantVerdict | 'error'> = {}) {
  const check = jest.fn(async (id: string) => {
    const v = verdicts[id] ?? 'not-registered';
    if (v === 'error') throw new TenantRegistryUnavailableError(new Error('db down'));
    return v;
  });
  const registry = { check } as unknown as TenantRegistryService;
  const interceptor = new TenantCheckInterceptor({ tenantCheck: mode, platformSync: false, serviceKey: null }, registry);
  let now = 5_000_000;
  interceptor.now = () => now;
  const handle = jest.fn(() => of('handled'));
  const run = (request: object, type = 'http') =>
    interceptor.intercept({ getType: () => type, switchToHttp: () => ({ getRequest: () => request }) } as never, { handle });
  return { interceptor, check, handle, run, advance: (ms: number) => (now += ms) };
}

const asUser = (instituteId: string | null) => ({ method: 'GET', url: '/x', user: { id: 'u1', instituteId } });
const ISLAND_PROPS = ['accountsUser', 'admissionUser', 'alumniUser', 'canteenUser', 'frontOfficeUser', 'hostelUser', 'inventoryUser', 'libUser', 'salesPurchaseUser', 'sportsUser', 'staffUser', 'feeUser', 'transportUser'];

describe('TenantCheckInterceptor', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  describe('off (the default)', () => {
    it('does nothing at all: no registry lookup, request goes through, even for an unregistered institute', async () => {
      const { run, check, handle } = setup('off');
      expect(await lastValueFrom(await run(asUser('ghost')))).toBe('handled');
      expect(check).not.toHaveBeenCalled();
      expect(handle).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe.each(['off', 'log', 'enforce'] as const)('routes with no authenticated user are skipped (%s)', (mode) => {
    it.each([
      ['login', { method: 'POST', url: '/api/auth/login', body: { email: 'a@b.c', password: 'x' }, headers: {} }],
      ['a public page', { method: 'GET', url: '/api/alumni/public', query: { instituteId: 'ghost' }, headers: {} }],
      ['health', { method: 'GET', url: '/', headers: {} }],
      ['a request that only CLAIMS an institute in the body, query or header', { method: 'POST', url: '/x', body: { instituteId: 'ghost' }, query: { institute_id: 'ghost' }, headers: { 'x-institute-id': 'ghost' } }],
    ])('%s', async (_name, request) => {
      const { run, check, handle } = setup(mode);
      expect(await lastValueFrom(await run(request))).toBe('handled');
      expect(handle).toHaveBeenCalledTimes(1);
      expect(check).not.toHaveBeenCalled(); // not even a database lookup
    });
  });

  describe('non-HTTP contexts are never checked', () => {
    it('lets them through in enforce mode', async () => {
      const { run, check } = setup('enforce');
      await lastValueFrom(await run(asUser('ghost'), 'rpc'));
      expect(check).not.toHaveBeenCalled();
    });
  });

  describe('log', () => {
    it('never blocks, even an institute that is not registered, suspended or unreadable', async () => {
      const { run, handle } = setup('log', { gone: 'not-registered', sus: 'suspended', broken: 'error' });
      for (const id of ['gone', 'sus', 'broken']) expect(await lastValueFrom(await run(asUser(id)))).toBe('handled');
      expect(handle).toHaveBeenCalledTimes(3);
    });

    it('logs a WOULD DENY line with the institute, the reason and the route', async () => {
      const { run } = setup('log', { gone: 'not-registered' });
      await run({ method: 'GET', url: '/api/front-office/visitors', frontOfficeUser: { instituteId: 'gone' } });
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/WOULD DENY: institute "gone" is not-registered \(GET \/api\/front-office\/visitors\)/));
    });

    it('does not log registered institutes', async () => {
      const { run } = setup('log', { fine: 'ok' });
      await run(asUser('fine'));
      expect(warn).not.toHaveBeenCalled();
    });

    it('logs one institute and reason at most once a minute, but counts every request', async () => {
      const { run, advance, interceptor } = setup('log', { gone: 'not-registered' });
      for (let i = 0; i < 10; i++) await run(asUser('gone'));
      expect(warn).toHaveBeenCalledTimes(1);
      advance(61_000);
      await run(asUser('gone'));
      expect(warn).toHaveBeenCalledTimes(2);
      warn.mockClear();
      const summary = interceptor.logSummary();
      expect(summary.denied).toEqual({ 'not-registered|gone': 11 });
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/summary \(log\): 1 institute\/reason pair\(s\) would be refused \[not-registered gone=11\]/));
    });

    it('the summary resets, and says nothing when there is nothing to say', async () => {
      const { run, interceptor } = setup('log', { gone: 'not-registered' });
      await run(asUser('gone'));
      interceptor.logSummary();
      warn.mockClear();
      expect(interceptor.logSummary()).toEqual({ denied: {}, noInstitute: 0 });
      expect(warn).not.toHaveBeenCalled();
    });

    it('counts authenticated requests that carry no institute at all (a sign of an island that is not seen)', async () => {
      const { run, interceptor, check } = setup('log');
      await run(asUser(null));
      await run({ method: 'GET', url: '/x', staffUser: { id: 's' } });
      expect(check).not.toHaveBeenCalled();
      expect(interceptor.logSummary().noInstitute).toBe(2);
    });
  });

  describe('enforce', () => {
    it('lets an ACTIVE or TRIAL institute through', async () => {
      const { run, handle } = setup('enforce', { a: 'ok' });
      expect(await lastValueFrom(await run(asUser('a')))).toBe('handled');
      expect(handle).toHaveBeenCalledTimes(1);
    });

    it('refuses an institute that is not registered: 403 TENANT_NOT_REGISTERED, handler never runs', async () => {
      const { run, handle } = setup('enforce', {});
      await expect(run(asUser('ghost'))).rejects.toBeInstanceOf(ForbiddenException);
      await expect(run(asUser('ghost'))).rejects.toMatchObject({ response: { error: 'TENANT_NOT_REGISTERED' } });
      expect(handle).not.toHaveBeenCalled();
    });

    it('refuses a SUSPENDED institute: 403 TENANT_SUSPENDED', async () => {
      const { run, handle } = setup('enforce', { s: 'suspended' });
      await expect(run(asUser('s'))).rejects.toMatchObject({ status: 403, response: { error: 'TENANT_SUSPENDED' } });
      expect(handle).not.toHaveBeenCalled();
    });

    it('FAILS CLOSED when the registry cannot be read and nothing is cached: 503, handler never runs', async () => {
      const { run, handle } = setup('enforce', { x: 'error' });
      await expect(run(asUser('x'))).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(run(asUser('x'))).rejects.toMatchObject({ response: { error: 'TENANT_CHECK_UNAVAILABLE' } });
      expect(handle).not.toHaveBeenCalled();
    });

    it('does not swallow an unexpected error as "unavailable"', async () => {
      const { run, check } = setup('enforce');
      check.mockRejectedValueOnce(new TypeError('a bug'));
      await expect(run(asUser('x'))).rejects.toBeInstanceOf(TypeError);
    });

    it('a user without an institute is skipped (the services refuse that user with requireInstituteId, as before)', async () => {
      const { run, handle, check } = setup('enforce');
      expect(await lastValueFrom(await run(asUser(null)))).toBe('handled');
      expect(check).not.toHaveBeenCalled();
      expect(handle).toHaveBeenCalledTimes(1);
    });

    it('the denial is logged as DENIED', async () => {
      const { run } = setup('enforce', {});
      await run(asUser('ghost')).catch(() => undefined);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/DENIED: institute "ghost" is not-registered/));
    });
  });

  describe.each(['core guard (request.user)', ...ISLAND_PROPS])('every auth island is seen: %s', (label) => {
    const property = label.startsWith('core') ? 'user' : label;
    it('a registered institute passes and an unregistered one is refused under enforce', async () => {
      const { run } = setup('enforce', { good: 'ok' });
      expect(await lastValueFrom(await run({ method: 'GET', url: '/x', [property]: { instituteId: 'good' } }))).toBe('handled');
      await expect(run({ method: 'GET', url: '/x', [property]: { institute_id: 'bad' } })).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
