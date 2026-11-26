import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BranchWriteGate } from './branch-write-gate';
import { PlatformAuthConfig } from './platform-auth.config';
import { PlatformTenantResolver } from './platform-tenant.resolver';
import { PlatformTokenGuard } from './platform-token.guard';
import { PlatformTokenVerifier } from './platform-token.verifier';
import { RequirePlatformPermission } from './require-platform-permission';
import { FakePlatformDb, FakeTenant } from './testing/fake-platform-db';
import { ISSUER, JwksServer, TID, TestKey, USER, makeKey, signToken, unsignedToken } from './testing/token-factory';

class Routes {
  @RequirePlatformPermission('erp.sample.view')
  list() {}

  @RequirePlatformPermission('erp.sample.view', { scope: 'branch', branchFrom: { param: 'branchId' } })
  inBranch() {}

  @RequirePlatformPermission('erp.sample.view', { branchFrom: { body: 'branch' } })
  write() {}

  @RequirePlatformPermission('platform.role.view')
  alwaysOn() {}

  @RequirePlatformPermission('erp.sample.view', { anyBranch: true })
  listing() {}

  plain() {}
}

const BR_A = 'a3f5c9d2-7e14-4b86-90ac-1d2e3f4a5b6c';
const BR_B = 'd81b3e60-95fa-4a2c-b7d4-8c0e6f1a2b39';
const BR_C = '3c9f1e2a-6b7d-4c8e-9a1b-2d3e4f5a6b7c';

describe('PlatformTokenGuard', () => {
  const server = new JwksServer();
  let key: TestKey;
  let url: string;
  let db: FakePlatformDb;
  let tenant: FakeTenant;
  let guard: PlatformTokenGuard;
  let config: PlatformAuthConfig;

  beforeAll(async () => {
    key = await makeKey('k1');
    server.keys = [key];
    url = await server.start();
  });
  afterAll(() => server.stop());

  beforeEach(() => {
    server.down = false;
    db = new FakePlatformDb();
    tenant = db.addTenant({ platform_tenant_id: TID, institute_id: 'inst-erp-1' });
    db.addBranch(tenant, { platform_branch_id: BR_A, code: 'A' });
    db.addBranch(tenant, { platform_branch_id: BR_B, code: 'B' });
    config = { enabled: true, jwksUrl: url, issuer: ISSUER, warnings: [] };
    guard = build(config);
  });

  function build(c: PlatformAuthConfig): PlatformTokenGuard {
    const verifier = c.enabled ? PlatformTokenVerifier.fromConfig({ jwksUrl: c.jwksUrl!, issuer: c.issuer! }) : null;
    return new PlatformTokenGuard(c, verifier, new PlatformTenantResolver(db as never), new BranchWriteGate(db as never), new Reflector());
  }

  function ctx(handler: keyof Routes, token: string | null, extra: Record<string, unknown> = {}): { context: ExecutionContext; request: Record<string, any> } {
    const request: Record<string, any> = { method: 'GET', headers: token === null ? {} : { authorization: `Bearer ${token}` }, params: {}, query: {}, body: {}, ...extra };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => Routes.prototype[handler],
      getClass: () => Routes,
    } as unknown as ExecutionContext;
    return { context, request };
  }

  async function refusal(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
    const e = await promise.then(
      () => null,
      (err) => err,
    );
    expect(e).toBeInstanceOf(HttpException);
    const body = (e as HttpException).getResponse() as { error?: string };
    return { status: (e as HttpException).getStatus(), code: body.error ?? '' };
  }

  const tokenWith = (claims: Record<string, unknown>, o: Record<string, unknown> = {}) => signToken(key, { claims, ...o });

  describe('a valid token', () => {
    it('is let in, and the request carries the user and the access (institute from the registry, not the token)', async () => {
      const { context, request } = ctx('list', await tokenWith({}));
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.platformUser).toEqual({ userRef: USER, instituteId: 'inst-erp-1', platformTenantId: TID });
      expect(request.platformAccess).toMatchObject({ userRef: USER, instituteId: 'inst-erp-1', tenantId: tenant.id, key: 'erp.sample.view', effectiveScope: 'all', branch: null });
    });

    it('TRIAL and ACTIVE tenants are both allowed', async () => {
      for (const status of ['TRIAL', 'ACTIVE'] as const) {
        tenant.status = status;
        const g = build(config); // fresh cache
        await expect(g.canActivate(ctx('list', await tokenWith({})).context)).resolves.toBe(true);
      }
    });

    it('a request that names a branch the grant covers gets that branch as the ERP knows it', async () => {
      const { context, request } = ctx('inBranch', await tokenWith({ grants: [{ b: [BR_A], p: ['erp.sample.view:branch'] }] }), { params: { branchId: BR_A } });
      await guard.canActivate(context);
      expect(request.platformAccess.branch).toMatchObject({ code: 'A' });
    });
  });

  describe('the token', () => {
    it('no token: 401', async () => {
      expect(await refusal(guard.canActivate(ctx('list', null).context))).toEqual({ status: 401, code: 'UNAUTHENTICATED' });
    });
    it.each([
      ['wrong audience', () => tokenWith({}, { aud: 'lms' })],
      ['wrong issuer', () => tokenWith({}, { iss: 'https://evil' })],
      ['expired', () => tokenWith({}, { issuedAtOffset: -1100 })],
      ['unknown kid', async () => signToken(await makeKey('nobody'))],
      ['unknown ver', () => tokenWith({ ver: 9 })],
      ['alg none', async () => unsignedToken()],
    ])('%s: 401, and it never reaches the tenant lookup', async (_n, make) => {
      expect(await refusal(guard.canActivate(ctx('list', await make()).context))).toEqual({ status: 401, code: 'UNAUTHENTICATED' });
      expect(db.tenantQueries).toBe(0);
    });
    it('the platform keys being unreachable: 503 PLATFORM_UNAVAILABLE (not 401)', async () => {
      server.down = true;
      expect(await refusal(guard.canActivate(ctx('list', await tokenWith({})).context))).toEqual({ status: 503, code: 'PLATFORM_UNAVAILABLE' });
    });
  });

  describe('the tenant', () => {
    it('unknown tenant: 403 TENANT_NOT_REGISTERED', async () => {
      db.tenants = [];
      expect(await refusal(guard.canActivate(ctx('list', await tokenWith({})).context))).toEqual({ status: 403, code: 'TENANT_NOT_REGISTERED' });
    });
    it('a tenant registered without a platform id is just as unknown', async () => {
      tenant.platform_tenant_id = null;
      expect(await refusal(guard.canActivate(ctx('list', await tokenWith({})).context))).toEqual({ status: 403, code: 'TENANT_NOT_REGISTERED' });
    });
    it('SUSPENDED: 403 TENANT_SUSPENDED', async () => {
      tenant.status = 'SUSPENDED';
      expect(await refusal(guard.canActivate(ctx('list', await tokenWith({})).context))).toEqual({ status: 403, code: 'TENANT_SUSPENDED' });
    });
    it('the registry cannot be read: 503 TENANT_CHECK_UNAVAILABLE (fails closed)', async () => {
      db.failing = true;
      expect(await refusal(guard.canActivate(ctx('list', await tokenWith({})).context))).toEqual({ status: 503, code: 'TENANT_CHECK_UNAVAILABLE' });
    });
  });

  describe('modules and permissions', () => {
    it('a module that is not in mods: 403 MODULE_NOT_LICENSED', async () => {
      expect(await refusal(guard.canActivate(ctx('list', await tokenWith({ mods: [] })).context))).toEqual({ status: 403, code: 'MODULE_NOT_LICENSED' });
    });
    it('*:all does not get round the module check', async () => {
      const token = await tokenWith({ mods: ['erp.library'], grants: [{ b: ['*'], p: ['*:all'] }] });
      expect(await refusal(guard.canActivate(ctx('list', token).context))).toEqual({ status: 403, code: 'MODULE_NOT_LICENSED' });
    });
    it('the always-on platform module needs no purchase', async () => {
      const token = await tokenWith({ mods: [], grants: [{ b: ['*'], p: ['platform.role.view:all'] }] });
      await expect(guard.canActivate(ctx('alwaysOn', token).context)).resolves.toBe(true);
    });
    it('a key the token does not hold: 403 PERMISSION_DENIED', async () => {
      const token = await tokenWith({ grants: [{ b: ['*'], p: ['platform.role.view:all'] }] });
      expect(await refusal(guard.canActivate(ctx('list', token).context))).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
    });
    it('a scope below the one the route needs: 403', async () => {
      const token = await tokenWith({ grants: [{ b: [BR_A], p: ['erp.sample.view:own'] }] });
      expect(await refusal(guard.canActivate(ctx('inBranch', token, { params: { branchId: BR_A } }).context))).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
    });
    it('a list route (anyBranch): a user with a grant in one branch only is let in, with that scope', async () => {
      const { context, request } = ctx('listing', await tokenWith({ grants: [{ b: [BR_A], p: ['erp.sample.view:branch'] }] }));
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.platformAccess.effectiveScope).toBe('branch');
    });
    it('a list route still checks the module', async () => {
      expect(await refusal(guard.canActivate(ctx('listing', await tokenWith({ mods: [] })).context))).toEqual({ status: 403, code: 'MODULE_NOT_LICENSED' });
    });
    it('a team entry grants nothing', async () => {
      const token = await tokenWith({ grants: [{ b: ['*'], p: ['erp.sample.view:team'] }] });
      expect(await refusal(guard.canActivate(ctx('list', token).context))).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
    });
    it('a route that did not ask for platform tokens is closed to them: 403', async () => {
      expect(await refusal(guard.canActivate(ctx('plain', await tokenWith({})).context))).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
    });

    it('Sales Executive in A + Branch Admin in B: no admin in A, admin in B', async () => {
      const grants = [
        { b: [BR_A], p: ['erp.sample.view:own'] },
        { b: [BR_B], p: ['erp.sample.view:all'] },
      ];
      const token = await tokenWith({ grants });
      expect(await refusal(guard.canActivate(ctx('inBranch', token, { params: { branchId: BR_A } }).context))).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
      const inB = ctx('inBranch', token, { params: { branchId: BR_B } });
      await expect(guard.canActivate(inB.context)).resolves.toBe(true);
      expect(inB.request.platformAccess.effectiveScope).toBe('all');
      // a branch the user has no grant in at all
      db.addBranch(tenant, { platform_branch_id: BR_C, code: 'C' });
      expect(await refusal(build(config).canActivate(ctx('inBranch', token, { params: { branchId: BR_C } }).context))).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
    });
  });

  describe('branches', () => {
    const adminEverywhere = { grants: [{ b: ['*'], p: ['erp.sample.view:all'] }] };

    it('a branch the ERP does not know, that the grant covers: 404 (authorization came first)', async () => {
      expect(await refusal(guard.canActivate(ctx('inBranch', await tokenWith(adminEverywhere), { params: { branchId: BR_C } }).context))).toEqual({ status: 404, code: 'NOT_FOUND' });
    });
    it('a branch the ERP does not know and the grant does not cover: 403, not 404 (no hint that it exists)', async () => {
      const token = await tokenWith({ grants: [{ b: [BR_A], p: ['erp.sample.view:all'] }] });
      expect(await refusal(guard.canActivate(ctx('inBranch', token, { params: { branchId: BR_C } }).context))).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
    });
    it('a branch id that is not a string: 400', async () => {
      expect(await refusal(guard.canActivate(ctx('inBranch', await tokenWith(adminEverywhere), { params: { branchId: ['a', 'b'] } }).context))).toEqual({ status: 400, code: 'VALIDATION_FAILED' });
    });
    it('a request naming no branch is a tenant-level request: it needs a "*" grant', async () => {
      const token = await tokenWith({ grants: [{ b: [BR_A], p: ['erp.sample.view:all'] }] });
      expect(await refusal(guard.canActivate(ctx('inBranch', token).context))).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
    });

    describe('a closed branch is read-only', () => {
      beforeEach(() => {
        db.branches.find((b) => b.platform_branch_id === BR_A)!.status = 'CLOSED';
      });

      it('a read in a closed branch is allowed', async () => {
        const { context } = ctx('write', await tokenWith(adminEverywhere), { method: 'GET', body: { branch: BR_A } });
        await expect(guard.canActivate(context)).resolves.toBe(true);
      });
      it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s into a closed branch: 422 BRANCH_CLOSED', async (method) => {
        const { context } = ctx('write', await tokenWith(adminEverywhere), { method, body: { branch: BR_A } });
        expect(await refusal(guard.canActivate(context))).toEqual({ status: 422, code: 'BRANCH_CLOSED' });
      });
      it('a write into an open branch is allowed', async () => {
        const { context } = ctx('write', await tokenWith(adminEverywhere), { method: 'POST', body: { branch: BR_B } });
        await expect(guard.canActivate(context)).resolves.toBe(true);
      });
      it('the status is read fresh: closing a branch bites on the very next write, despite the 60-second tenant cache', async () => {
        const open = db.branches.find((b) => b.platform_branch_id === BR_B)!;
        const token = await tokenWith(adminEverywhere);
        const post = () => ctx('write', token, { method: 'POST', body: { branch: BR_B } }).context;
        await expect(guard.canActivate(post())).resolves.toBe(true); // tenant and branches are now cached
        open.status = 'CLOSED';
        expect(await refusal(guard.canActivate(post()))).toEqual({ status: 422, code: 'BRANCH_CLOSED' });
        open.status = 'ACTIVE'; // and reopening is as immediate
        await expect(guard.canActivate(post())).resolves.toBe(true);
      });
      it('a user without permission in a closed branch gets 403, not 422 (authorization first)', async () => {
        const token = await tokenWith({ grants: [{ b: [BR_B], p: ['erp.sample.view:all'] }] });
        const { context } = ctx('write', token, { method: 'POST', body: { branch: BR_A } });
        expect(await refusal(guard.canActivate(context))).toEqual({ status: 403, code: 'PERMISSION_DENIED' });
      });
      it('the database failing during the check fails closed: 503', async () => {
        const token = await tokenWith(adminEverywhere);
        const post = () => ctx('write', token, { method: 'POST', body: { branch: BR_B } }).context;
        await guard.canActivate(post()); // cache the tenant
        db.failing = true;
        expect(await refusal(guard.canActivate(post()))).toEqual({ status: 503, code: 'TENANT_CHECK_UNAVAILABLE' });
      });
    });
  });

  describe('the flag', () => {
    it('off: the guard answers 404 for any request and does not look at the token', async () => {
      const off = build({ enabled: false, jwksUrl: null, issuer: null, warnings: [] });
      server.hits = 0;
      const e = await off.canActivate(ctx('list', await tokenWith({})).context).then(
        () => null,
        (err) => err,
      );
      expect((e as HttpException).getStatus()).toBe(404);
      expect(server.hits).toBe(0);
      expect(db.tenantQueries).toBe(0);
    });
  });
});
