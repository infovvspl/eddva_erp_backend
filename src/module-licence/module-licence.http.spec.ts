import { CanActivate, Controller, ExecutionContext, Get, Global, INestApplication, Module, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import request from 'supertest';
import { PrismaService } from '../prisma/prisma.service';
import { PlatformAuthModule } from '../platform-auth/platform-auth.module';
import { PlatformTokenGuard } from '../platform-auth/platform-token.guard';
import { RequirePlatformPermission } from '../platform-auth/require-platform-permission';
import { FakePlatformDb } from '../platform-auth/testing/fake-platform-db';
import { ISSUER, JwksServer, TID, TestKey, makeKey, signToken } from '../platform-auth/testing/token-factory';
import { CATALOGUE_TTL_MS, LmsModuleCatalogue } from './lms-module-catalogue.service';
import { ModuleLicenceInterceptor } from './module-licence.interceptor';
import { ModuleLicenceModule } from './module-licence.module';

/** Stands in for a module login guard: whoever sends x-institute is a signed-in user of that institute (a `*User` property, as every island sets). */
class FakeLoginGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const institute = req.headers['x-institute'];
    if (institute) req.fakeUser = { institute_id: institute };
    return true;
  }
}

@Controller('api/hostel')
class HostelController {
  @Get('rooms')
  @UseGuards(FakeLoginGuard)
  rooms() {
    return { ok: 'hostel' };
  }
  @Get('auth/sso')
  sso() {
    return { ok: 'sso' };
  }
}
@Controller('api/library')
@UseGuards(FakeLoginGuard)
class LibraryController {
  @Get('books')
  books() {
    return { ok: 'library' };
  }
}
@Controller('api/staff')
@UseGuards(FakeLoginGuard)
class StaffController {
  @Get('members')
  members() {
    return { ok: 'staff' };
  }
}
@Controller('api/student-fees')
@UseGuards(FakeLoginGuard)
class FeesController {
  @Get('payments')
  payments() {
    return { ok: 'fees' };
  }
}
@Controller('api/auth')
class AuthController {
  @Get('me')
  me() {
    return { ok: 'auth' };
  }
}
@Controller('api/brand-new-module')
@UseGuards(FakeLoginGuard)
class UnmappedController {
  @Get('things')
  things() {
    return { ok: 'new' };
  }
}
/** A route that accepts platform tokens, on a gated prefix, guarded by the REAL platform guard (no production route does yet). */
@Controller('api/hostel/platform')
class HostelPlatformController {
  @Get('rooms')
  @UseGuards(PlatformTokenGuard)
  @RequirePlatformPermission('erp.sample.view', { anyBranch: true })
  rooms() {
    return { ok: 'hostel-platform' };
  }
}

const BRANCH_A = 'a3f5c9d2-7e14-4b86-90ac-1d2e3f4a5b6c';

describe('module licence over HTTP (fake LMS, real guard and interceptor)', () => {
  const jwks = new JwksServer();
  let key: TestKey;
  let jwksUrl: string;
  let lms: Server;
  let lmsUrl: string;
  const lists: Record<string, string[]> = {};
  let lmsDown = false;
  let lmsCalls: string[];
  let db: FakePlatformDb;
  let app: INestApplication | undefined;
  const saved = { ...process.env };

  beforeAll(async () => {
    key = await makeKey('k1');
    jwks.keys = [key];
    jwksUrl = await jwks.start();
    lms = createServer((req, res) => {
      const url = new URL(req.url!, 'http://x');
      const institute = url.searchParams.get('instituteId') ?? '';
      lmsCalls.push(institute);
      if (lmsDown || req.headers['x-internal-key'] !== 'internal-key') {
        res.statusCode = lmsDown ? 500 : 401;
        res.end('no');
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: lists[institute] ?? [] }));
    });
    await new Promise<void>((r) => lms.listen(0, '127.0.0.1', r));
    lmsUrl = `http://127.0.0.1:${(lms.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await jwks.stop();
    await new Promise<void>((r) => lms.close(() => r()));
  });

  beforeEach(() => {
    lmsDown = false;
    lmsCalls = [];
    for (const k of Object.keys(lists)) delete lists[k];
    lists['school-licensed'] = ['/hostel', '/library'];
    lists['school-library-only'] = ['/library'];
    lists['school-none'] = [];
    db = new FakePlatformDb();
    const tenant = db.addTenant({ platform_tenant_id: TID, institute_id: 'inst-erp-1' });
    db.addBranch(tenant, { platform_branch_id: BRANCH_A, code: 'A' });
  });
  afterEach(async () => {
    await app?.close();
    app = undefined;
    process.env = { ...saved };
  });

  async function start(mode: string | undefined) {
    if (mode) process.env.ERP_MODULE_LICENCE = mode;
    else delete process.env.ERP_MODULE_LICENCE;
    process.env.LMS_BASE_URL = lmsUrl;
    process.env.INTERNAL_API_KEY = 'internal-key';
    process.env.PLATFORM_TOKEN_ENABLED = 'true';
    process.env.PLATFORM_JWKS_URL = jwksUrl;
    process.env.PLATFORM_ISSUER = ISSUER;
    const fakePrisma = { erpTenant: db.erpTenant, erpBranch: db.erpBranch, frontOfficeDepartment: { findMany: async () => [] } };
    @Global()
    @Module({ providers: [{ provide: PrismaService, useValue: fakePrisma }], exports: [PrismaService] })
    class FakePrismaModule {}
    @Module({
      imports: [FakePrismaModule, PlatformAuthModule, ModuleLicenceModule],
      controllers: [HostelController, LibraryController, StaffController, FeesController, AuthController, UnmappedController, HostelPlatformController],
    })
    class TestAppModule {}
    const moduleRef = await Test.createTestingModule({ imports: [TestAppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    return { http: request(app.getHttpServer()), catalogue: app.get(LmsModuleCatalogue, { strict: false }), interceptor: app.get(ModuleLicenceInterceptor, { strict: false }) };
  }

  const as = (institute: string) => ({ 'x-institute': institute });
  const platformHeaders = async (mods: string[]) => ({ Authorization: `Bearer ${await signToken(key, { claims: { mods, grants: [{ b: ['*'], p: ['erp.sample.view:all'] }] } })}` });

  describe('ERP_MODULE_LICENCE=enforce, old-style logins', () => {
    it('licensed: the institute has /hostel in the LMS list', async () => {
      const { http } = await start('enforce');
      const res = await http.get('/api/hostel/rooms').set(as('school-licensed'));
      expect([res.status, res.body]).toEqual([200, { ok: 'hostel' }]);
      expect(lmsCalls).toEqual(['school-licensed']);
    });

    it('unlicensed: 403 MODULE_NOT_LICENSED, and the handler did not run', async () => {
      const { http } = await start('enforce');
      const res = await http.get('/api/hostel/rooms').set(as('school-library-only'));
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ error: 'MODULE_NOT_LICENSED', message: 'This institute does not have the ERP hostel module.' });
      expect((await http.get('/api/library/books').set(as('school-library-only'))).status).toBe(200);
    });

    it('an institute with nothing assigned (empty list) is refused everywhere that is gated', async () => {
      const { http } = await start('enforce');
      expect((await http.get('/api/hostel/rooms').set(as('school-none'))).status).toBe(403);
      expect((await http.get('/api/library/books').set(as('school-none'))).status).toBe(403);
    });

    it('the second request is answered from the cache: one call to the LMS', async () => {
      const { http } = await start('enforce');
      await http.get('/api/hostel/rooms').set(as('school-licensed'));
      await http.get('/api/library/books').set(as('school-licensed'));
      expect(lmsCalls).toEqual(['school-licensed']);
    });

    it('LMS down WITH a cached list: the cached list decides (even past 5 minutes, up to 24 hours), and still refuses a module it lacks', async () => {
      const { http, catalogue } = await start('enforce');
      let clock = Date.now();
      catalogue.now = () => clock;
      expect((await http.get('/api/hostel/rooms').set(as('school-licensed'))).status).toBe(200);
      lmsDown = true;
      clock += CATALOGUE_TTL_MS + 60_000;
      expect((await http.get('/api/hostel/rooms').set(as('school-licensed'))).status).toBe(200);
      expect((await http.get('/api/library/books').set(as('school-licensed'))).status).toBe(200);
      lists['x'] = [];
      expect((await http.get('/api/transport/x').set(as('school-licensed'))).status).toBe(404); // no such route: not a licence matter
      clock += 25 * 60 * 60_000;
      const tooOld = await http.get('/api/hostel/rooms').set(as('school-licensed'));
      expect([tooOld.status, tooOld.body.error]).toEqual([503, 'MODULE_CHECK_UNAVAILABLE']);
    });

    it('LMS down WITHOUT a cached list: 503 MODULE_CHECK_UNAVAILABLE, never allowed', async () => {
      lmsDown = true;
      const { http } = await start('enforce');
      const res = await http.get('/api/hostel/rooms').set(as('school-licensed'));
      expect([res.status, res.body.error]).toEqual([503, 'MODULE_CHECK_UNAVAILABLE']);
    });

    it('login, SSO and other routes with nobody signed in are not checked (no LMS call)', async () => {
      lmsDown = true;
      const { http } = await start('enforce');
      expect((await http.get('/api/hostel/auth/sso')).status).toBe(200);
      expect((await http.get('/api/hostel/rooms')).status).toBe(200); // no guard identified a user: the module's own guard is what refuses
      expect(lmsCalls).toEqual([]);
    });

    it('exempt routes are not checked, even for an institute with nothing', async () => {
      const { http } = await start('enforce');
      expect((await http.get('/api/auth/me').set(as('school-none'))).status).toBe(200);
      expect(lmsCalls).toEqual([]);
    });

    it('a route nobody classified is refused', async () => {
      const { http } = await start('enforce');
      expect((await http.get('/api/brand-new-module/things').set(as('school-licensed'))).status).toBe(403);
    });

    it('erp.hr and erp.fees: allowed for old-style logins whatever the LMS says, and the LMS is not asked', async () => {
      lmsDown = true;
      const { http, interceptor } = await start('enforce');
      expect((await http.get('/api/staff/members').set(as('school-none'))).status).toBe(200);
      expect((await http.get('/api/student-fees/payments').set(as('school-none'))).status).toBe(200);
      expect(lmsCalls).toEqual([]);
      expect(interceptor.logSummary().unlistedUsage).toEqual({ 'legacy-unlisted|school-none|erp.hr': 1, 'legacy-unlisted|school-none|erp.fees': 1 });
    });
  });

  describe('ERP_MODULE_LICENCE=enforce, platform tokens (real PlatformTokenGuard, real signed tokens)', () => {
    it('the token has a module of the route in mods: allowed, and the LMS is not asked', async () => {
      const { http } = await start('enforce');
      const res = await http.get('/api/hostel/platform/rooms').set(await platformHeaders(['erp.front_office', 'erp.hostel']));
      expect([res.status, res.body]).toEqual([200, { ok: 'hostel-platform' }]);
      expect(lmsCalls).toEqual([]);
    });

    it('the permission is fine but the route module is not in mods: 403 MODULE_NOT_LICENSED from the licence check', async () => {
      const { http } = await start('enforce');
      const res = await http.get('/api/hostel/platform/rooms').set(await platformHeaders(['erp.front_office']));
      expect([res.status, res.body.error]).toEqual([403, 'MODULE_NOT_LICENSED']);
    });

    it('*:all does not help: only mods count', async () => {
      const { http } = await start('enforce');
      const token = await signToken(key, { claims: { mods: ['erp.front_office'], grants: [{ b: ['*'], p: ['*:all'] }] } });
      expect((await http.get('/api/hostel/platform/rooms').set({ Authorization: `Bearer ${token}` })).status).toBe(403);
    });

    it('the permission key itself is still checked first by the guard: a module the key needs, not in mods, is refused by the guard', async () => {
      const { http } = await start('enforce');
      const res = await http.get('/api/hostel/platform/rooms').set(await platformHeaders(['erp.hostel'])); // key erp.sample.view needs erp.front_office
      expect([res.status, res.body.error]).toEqual([403, 'MODULE_NOT_LICENSED']);
    });

    it('the sample endpoint (exempt) keeps working for a platform token whatever its mods', async () => {
      const { http } = await start('enforce');
      const res = await http.get('/api/platform/sample/departments').set(await platformHeaders(['erp.front_office']));
      expect(res.status).toBe(200);
    });
  });

  describe('ERP_MODULE_LICENCE=log', () => {
    it('refuses nothing, and counts what enforce would refuse', async () => {
      const { http, interceptor } = await start('log');
      expect((await http.get('/api/hostel/rooms').set(as('school-library-only'))).status).toBe(200);
      expect((await http.get('/api/hostel/platform/rooms').set(await platformHeaders(['erp.front_office']))).status).toBe(200);
      lmsDown = true;
      expect((await http.get('/api/library/books').set(as('school-new'))).status).toBe(200);
      expect(interceptor.logSummary().denied).toEqual({
        'not-licensed|school-library-only|erp.hostel': 1,
        'not-licensed|inst-erp-1|erp.hostel': 1,
        'unavailable|school-new|erp.library': 1,
      });
    });
  });

  describe('ERP_MODULE_LICENCE unset (off)', () => {
    it('nothing is checked and the LMS is never called', async () => {
      lmsDown = true;
      const { http } = await start(undefined);
      expect((await http.get('/api/hostel/rooms').set(as('school-none'))).status).toBe(200);
      expect((await http.get('/api/brand-new-module/things').set(as('school-none'))).status).toBe(200);
      expect((await http.get('/api/hostel/platform/rooms').set(await platformHeaders(['erp.front_office']))).status).toBe(200);
      expect(lmsCalls).toEqual([]);
    });
  });
});
