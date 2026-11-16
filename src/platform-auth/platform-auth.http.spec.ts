import { createSecretKey } from 'node:crypto';
import { CanActivate, Controller, ExecutionContext, Get, Global, INestApplication, Module, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SignJWT, jwtVerify } from 'jose';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service';
import { PlatformAuthModule } from './platform-auth.module';
import { PlatformOrLegacyGuard, pathFor } from './platform-or-legacy.guard';
import { PlatformTokenVerifier } from './platform-token.verifier';
import { RequirePlatformPermission } from './require-platform-permission';
import { FakePlatformDb } from './testing/fake-platform-db';
import { ISSUER, JwksServer, TID, TestKey, USER, makeKey, signToken, unsignedToken } from './testing/token-factory';
import { matches } from './testing/where-evaluator';

// A KeyObject, not a Uint8Array: jest runs tests in a separate realm where jose rejects a TextEncoder result.
const secretOf = (s: string) => createSecretKey(Buffer.from(s));
const SECRET = secretOf('legacy-login-secret-legacy-login-secret');
const BR_A = 'a3f5c9d2-7e14-4b86-90ac-1d2e3f4a5b6c';
const BR_B = 'd81b3e60-95fa-4a2c-b7d4-8c0e6f1a2b39';

/** Stand-ins for a module's existing guards: the JWT guard (HS256 login token) and a second guard behind it. */
const calls = { jwt: 0, second: 0 };
class LegacyJwtGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    calls.jwt += 1;
    const req = context.switchToHttp().getRequest();
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw new UnauthorizedException('legacy: no token');
    try {
      const { payload } = await jwtVerify(token, SECRET, { algorithms: ['HS256'] });
      req.legacyUser = { institute_id: 'legacy-inst', id: payload.sub };
      return true;
    } catch {
      throw new UnauthorizedException('legacy: bad token');
    }
  }
}
class LegacySecondGuard implements CanActivate {
  canActivate(): boolean {
    calls.second += 1;
    return true;
  }
}

@Controller('t')
@UseGuards(PlatformOrLegacyGuard(LegacyJwtGuard, LegacySecondGuard))
class TestController {
  @Get('both')
  @RequirePlatformPermission('erp.sample.view')
  both(@Req() req: Record<string, unknown>) {
    return { legacy: !!req.legacyUser, platform: !!req.platformUser };
  }
  @Get('legacy-only')
  legacyOnly(@Req() req: Record<string, unknown>) {
    return { legacy: !!req.legacyUser, platform: !!req.platformUser };
  }
}

const legacyToken = (extra: Record<string, unknown> = {}, secret = SECRET) =>
  new SignJWT({ ...extra }).setProtectedHeader({ alg: 'HS256' }).setSubject('42').setExpirationTime('15m').sign(secret);

describe('platform tokens over HTTP', () => {
  const server = new JwksServer();
  let key: TestKey;
  let url: string;
  let db: FakePlatformDb;
  let app: INestApplication | undefined;
  const departments: Record<string, unknown>[] = [];
  let verifySpy: jest.SpyInstance;

  beforeAll(async () => {
    key = await makeKey('k1');
    server.keys = [key];
    url = await server.start();
  });
  afterAll(async () => {
    await server.stop();
  });

  beforeEach(() => {
    db = new FakePlatformDb();
    const tenant = db.addTenant({ platform_tenant_id: TID, institute_id: 'inst-erp-1' });
    db.addBranch(tenant, { platform_branch_id: BR_A, code: 'A', id: 'erp-A' });
    db.addBranch(tenant, { platform_branch_id: BR_B, code: 'B', id: 'erp-B' });
    departments.length = 0;
    departments.push(
      { department_id: 1, name: 'Admissions A', institute_id: 'inst-erp-1', branch_id: 'erp-A' },
      { department_id: 2, name: 'Admissions B', institute_id: 'inst-erp-1', branch_id: 'erp-B' },
      { department_id: 3, name: 'Head office', institute_id: 'inst-erp-1', branch_id: null },
      { department_id: 4, name: 'Other school', institute_id: 'inst-other', branch_id: 'erp-A' },
    );
    calls.jwt = 0;
    calls.second = 0;
    server.hits = 0;
    verifySpy = jest.spyOn(PlatformTokenVerifier.prototype, 'verify');
  });

  afterEach(async () => {
    verifySpy.mockRestore();
    await app?.close();
    app = undefined;
    delete process.env.PLATFORM_TOKEN_ENABLED;
    delete process.env.PLATFORM_JWKS_URL;
    delete process.env.PLATFORM_ISSUER;
  });

  async function start(enabled: boolean): Promise<request.Agent> {
    if (enabled) {
      process.env.PLATFORM_TOKEN_ENABLED = 'true';
      process.env.PLATFORM_JWKS_URL = url;
      process.env.PLATFORM_ISSUER = ISSUER;
    }
    const fakePrisma = {
      ...db,
      erpTenant: db.erpTenant,
      erpBranch: db.erpBranch,
      frontOfficeDepartment: {
        findMany: async ({ where }: { where: Record<string, unknown> }) => departments.filter((d) => matches(d, where)).map(({ department_id, name, branch_id }) => ({ department_id, name, branch_id })),
      },
    };
    @Global()
    @Module({ providers: [{ provide: PrismaService, useValue: fakePrisma }], exports: [PrismaService] })
    class FakePrismaModule {}
    @Module({ imports: [FakePrismaModule, PlatformAuthModule], controllers: [TestController] })
    class TestAppModule {}
    const moduleRef = await Test.createTestingModule({ imports: [TestAppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    return request(app.getHttpServer()) as unknown as request.Agent;
  }

  const platformToken = (claims: Record<string, unknown> = {}, o: Record<string, unknown> = {}) => signToken(key, { claims, ...o });
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const rawToken = (header: Record<string, unknown>, payload: Record<string, unknown> = {}) =>
    `${Buffer.from(JSON.stringify(header)).toString('base64url')}.${Buffer.from(JSON.stringify({ iss: ISSUER, aud: 'erp', ...payload })).toString('base64url')}.c2ln`;

  describe('pathFor: the algorithm picks the path', () => {
    it.each([
      [true, undefined, 'legacy'],
      [true, 'Basic abc', 'legacy'],
      [false, 'Bearer anything', 'legacy'],
      [true, `Bearer ${rawToken({ alg: 'RS256' })}`, 'platform'],
      [true, `Bearer ${rawToken({ alg: 'HS256' })}`, 'legacy'],
      [true, `Bearer ${rawToken({ alg: 'HS512' })}`, 'legacy'],
      [true, `Bearer ${rawToken({ alg: 'none' })}`, 'reject'],
      [true, `Bearer ${rawToken({ alg: 'RS512' })}`, 'reject'],
      [true, `Bearer ${rawToken({ alg: 'ES256' })}`, 'reject'],
      [true, `Bearer ${rawToken({})}`, 'reject'],
      [true, 'Bearer not-a-jwt', 'reject'],
    ])('flag %s, %s -> %s', (enabled, header, expected) => {
      expect(pathFor(enabled, header as string | undefined)).toBe(expected);
    });
  });

  describe('flag ON: a bad RS256 token never reaches the legacy guards', () => {
    it.each([
      ['wrong audience', () => platformToken({}, { aud: 'lms' })],
      ['wrong issuer', () => platformToken({}, { iss: 'https://evil' })],
      ['expired', () => platformToken({}, { issuedAtOffset: -1200 })],
      ['unknown kid', async () => signToken(await makeKey('stranger'))],
      ['unknown ver', () => platformToken({ ver: 3 })],
    ])('%s: 401 and the legacy guards were not called', async (_n, make) => {
      const agent = await start(true);
      const res = await agent.get('/t/both').set(bearer(await make()));
      expect(res.status).toBe(401);
      expect(res.body.error).toBe('UNAUTHENTICATED');
      expect(calls).toEqual({ jwt: 0, second: 0 });
    });
  });

  describe('flag ON: a bad HS256 token never reaches the platform verifier', () => {
    it('signed with the wrong secret: 401 from the legacy guard, the platform verifier and JWKS untouched', async () => {
      const agent = await start(true);
      const res = await agent.get('/t/both').set(bearer(await legacyToken({}, secretOf('another-secret-another-secret-123456'))));
      expect(res.status).toBe(401);
      expect(res.body.message).toBe('legacy: bad token');
      expect(calls.jwt).toBe(1);
      expect(verifySpy).not.toHaveBeenCalled();
      expect(server.hits).toBe(0);
    });

    it('an HS256 token dressed up as a platform token (platform issuer and claims) never becomes a platform identity', async () => {
      const agent = await start(true);
      const forged = await new SignJWT({ ver: 1, tid: TID, edition: 'COACHING', mods: ['*'], grants: [{ b: ['*'], p: ['*:all'] }] })
        .setProtectedHeader({ alg: 'HS256', kid: key.kid })
        .setIssuer(ISSUER)
        .setAudience('erp')
        .setSubject(USER)
        .setExpirationTime('15m')
        .sign(SECRET);
      const res = await agent.get('/t/both').set(bearer(forged));
      expect(verifySpy).not.toHaveBeenCalled();
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ legacy: true, platform: false }); // handled as a legacy login, never as a platform user
    });
  });

  describe('flag ON: tokens neither path accepts', () => {
    it.each([
      ['alg none', () => unsignedToken()],
      ['RS512', () => rawToken({ alg: 'RS512', kid: 'k1' })],
      ['ES256', () => rawToken({ alg: 'ES256', kid: 'k1' })],
      ['a malformed token', () => 'not.a.jwt'],
    ])('%s: 401, neither path is reached', async (_n, make) => {
      const agent = await start(true);
      const res = await agent.get('/t/both').set(bearer(make()));
      expect(res.status).toBe(401);
      expect(calls).toEqual({ jwt: 0, second: 0 });
      expect(verifySpy).not.toHaveBeenCalled();
    });
  });

  describe('flag ON: good tokens', () => {
    it('a valid platform token passes with the platform user and no legacy guard', async () => {
      const agent = await start(true);
      const res = await agent.get('/t/both').set(bearer(await platformToken()));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ legacy: false, platform: true });
      expect(calls).toEqual({ jwt: 0, second: 0 });
    });

    it('a valid legacy token passes through the legacy guards, in order, with no platform work', async () => {
      const agent = await start(true);
      const res = await agent.get('/t/both').set(bearer(await legacyToken()));
      expect(res.body).toEqual({ legacy: true, platform: false });
      expect(calls).toEqual({ jwt: 1, second: 1 });
      expect(verifySpy).not.toHaveBeenCalled();
      expect(server.hits).toBe(0);
    });

    it('a valid platform token on a route that did not ask for platform tokens is 403 (the legacy-only route stays closed)', async () => {
      const agent = await start(true);
      const res = await agent.get('/t/legacy-only').set(bearer(await platformToken()));
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('PERMISSION_DENIED');
    });

    it('no Authorization header: the legacy guard answers, with its own message', async () => {
      const agent = await start(true);
      const res = await agent.get('/t/both');
      expect(res.status).toBe(401);
      expect(res.body.message).toBe('legacy: no token');
      expect(verifySpy).not.toHaveBeenCalled();
    });
  });

  describe('flag OFF: nothing changes', () => {
    it('a legacy token behaves exactly as before', async () => {
      const agent = await start(false);
      const res = await agent.get('/t/both').set(bearer(await legacyToken()));
      expect(res.body).toEqual({ legacy: true, platform: false });
      expect(calls).toEqual({ jwt: 1, second: 1 });
    });

    it('a platform token is just an unknown token to the legacy guard: its 401, no platform code, no JWKS fetch', async () => {
      const agent = await start(false);
      const res = await agent.get('/t/both').set(bearer(await platformToken()));
      expect(res.status).toBe(401);
      expect(res.body.message).toBe('legacy: bad token');
      expect(verifySpy).not.toHaveBeenCalled();
      expect(server.hits).toBe(0);
    });

    it('JWKS and issuer set but the flag off: ignored, the application starts and nothing is fetched', async () => {
      process.env.PLATFORM_JWKS_URL = 'http://127.0.0.1:1/never';
      process.env.PLATFORM_ISSUER = ISSUER;
      const agent = await start(false);
      const res = await agent.get('/t/both').set(bearer(await legacyToken()));
      expect(res.status).toBe(200);
    });
  });

  describe('the sample endpoint (GET /api/platform/sample/departments)', () => {
    const URL_ = '/api/platform/sample/departments';
    const names = (res: request.Response) => res.body.departments.map((d: { name: string }) => d.name);

    it('flag OFF: it does not exist (404), token or not', async () => {
      const agent = await start(false);
      expect((await agent.get(URL_)).status).toBe(404);
      expect((await agent.get(URL_).set(bearer(await platformToken()))).status).toBe(404);
    });

    it('allowed: the tenant has the module, and only the permitted branch is returned', async () => {
      const agent = await start(true);
      const token = await platformToken({ grants: [{ b: [BR_A], p: ['erp.sample.view:branch'] }] });
      const res = await agent.get(URL_).set(bearer(token));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ user: USER, instituteId: 'inst-erp-1', effectiveScope: 'branch' });
      expect(names(res)).toEqual(['Admissions A']);
    });

    it('all with "*": the whole institute including the branchless department, never another institute', async () => {
      const agent = await start(true);
      const res = await agent.get(URL_).set(bearer(await platformToken()));
      expect(names(res)).toEqual(['Admissions A', 'Admissions B', 'Head office']);
    });

    it('Sales Executive in A + Branch Admin in B: sees B in full, A only as own (departments have no owner, so nothing in A)', async () => {
      const agent = await start(true);
      const token = await platformToken({
        grants: [
          { b: [BR_A], p: ['erp.sample.view:own'] },
          { b: [BR_B], p: ['erp.sample.view:all'] },
        ],
      });
      expect(names(await agent.get(URL_).set(bearer(token)))).toEqual(['Admissions B']);
    });

    it('a tenant without the module: 403 MODULE_NOT_LICENSED', async () => {
      const agent = await start(true);
      const res = await agent.get(URL_).set(bearer(await platformToken({ mods: ['erp.library'] })));
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('MODULE_NOT_LICENSED');
    });

    it('no token 401; a legacy token is not a platform token (401)', async () => {
      const agent = await start(true);
      expect((await agent.get(URL_)).status).toBe(401);
      expect((await agent.get(URL_).set(bearer(await legacyToken()))).status).toBe(401);
    });

    it('unknown tenant 403 TENANT_NOT_REGISTERED; suspended 403 TENANT_SUSPENDED', async () => {
      const agent = await start(true);
      const stranger = await agent.get(URL_).set(bearer(await platformToken({ tid: '99999999-0000-4000-8000-000000000000' })));
      expect([stranger.status, stranger.body.error]).toEqual([403, 'TENANT_NOT_REGISTERED']);
      db.tenants[0].status = 'SUSPENDED';
      const suspended = await agent.get(URL_).set(bearer(await platformToken()));
      expect([suspended.status, suspended.body.error]).toEqual([403, 'TENANT_SUSPENDED']);
    });
  });
});
