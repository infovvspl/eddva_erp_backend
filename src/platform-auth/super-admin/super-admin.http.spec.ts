import { Global, INestApplication, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { KeyObject, generateKeyPairSync, sign } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../../prisma/prisma.service';
import { PlatformAuthModule } from '../platform-auth.module';
import { FakePlatformDb } from '../testing/fake-platform-db';
import { ISSUER, JwksServer, TID, TestKey, makeKey, signToken } from '../testing/token-factory';
import { SuperAdminTokenError, buildSuperAdminClaims, encodeSuperAdminToken } from './super-admin-token';
import vectors from '../contract/super-admin-vectors.json';
import example from '../contract/platform-token-super-admin.example.json';

const UID = '7d3f0a52-91c4-4e6b-8a1d-2c5b9e4f7a30';
const SID = 'c1f4a6e8-3b52-47d9-9e0a-6d8b1f2c4a75';

describe('Super Admin endpoints of the ERP', () => {
  const server = new JwksServer();
  let userKey: TestKey;
  let saPrivate: KeyObject;
  let otherPrivate: KeyObject;
  let url: string;
  let app: INestApplication | undefined;
  let db: FakePlatformDb;

  beforeAll(async () => {
    userKey = await makeKey('user-1');
    const sa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    saPrivate = sa.privateKey;
    otherPrivate = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    const saJwk = { ...sa.publicKey.export({ format: 'jwk' }), kid: 'sa-1', alg: 'RS256', use: 'sig', eddva_kind: 'super_admin' };
    server.keys = [userKey, { kid: 'sa-1', privateKey: undefined as never, jwk: saJwk }];
    url = await server.start();
  });
  afterAll(async () => {
    await server.stop();
  });
  beforeEach(() => {
    db = new FakePlatformDb();
    const tenant = db.addTenant({ platform_tenant_id: TID, institute_id: 'inst-erp-1', name: 'EduNet Demo', slug: 'edunet-demo' });
    db.addBranch(tenant, { platform_branch_id: 'a3f5c9d2-7e14-4b86-90ac-1d2e3f4a5b6c', code: 'A', name: 'Branch A', id: 'erp-A' });
  });
  afterEach(async () => {
    await app?.close();
    app = undefined;
    for (const k of ['ERP_SUPER_ADMIN_TOKEN', 'PLATFORM_TOKEN_ENABLED', 'PLATFORM_JWKS_URL', 'PLATFORM_ISSUER']) delete process.env[k];
  });

  async function start(opts: { superAdmin: boolean; userTokens?: boolean }) {
    if (opts.superAdmin) process.env.ERP_SUPER_ADMIN_TOKEN = 'true';
    if (opts.userTokens) process.env.PLATFORM_TOKEN_ENABLED = 'true';
    if (opts.superAdmin || opts.userTokens) {
      process.env.PLATFORM_JWKS_URL = url;
      process.env.PLATFORM_ISSUER = ISSUER;
    }
    @Global()
    @Module({ providers: [{ provide: PrismaService, useValue: { ...db, erpTenant: { ...db.erpTenant, findMany: async () => db.tenants.map((t) => ({ ...t, branches: db.branches.filter((b) => b.tenant_id === t.id) })) }, erpBranch: db.erpBranch, frontOfficeDepartment: { findMany: async () => [] } } }], exports: [PrismaService] })
    class FakePrismaModule {}
    @Module({ imports: [FakePrismaModule, PlatformAuthModule] })
    class TestAppModule {}
    const moduleRef = await Test.createTestingModule({ imports: [TestAppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    return request(app.getHttpServer());
  }

  const saToken = (over: { aud?: 'platform' | 'lms' | 'erp'; key?: KeyObject; kid?: string; at?: Date } = {}) => {
    const claims = buildSuperAdminClaims({ issuer: ISSUER, audience: over.aud ?? 'erp', userId: UID, sessionId: SID, amr: ['pwd', 'otp'], issuedAt: over.at ?? new Date() });
    return encodeSuperAdminToken(claims, over.kid ?? 'sa-1', (i) => sign('RSA-SHA256', Buffer.from(i), over.key ?? saPrivate).toString('base64url'));
  };
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

  it('does not exist (404) while ERP_SUPER_ADMIN_TOKEN is off, whatever token is sent', async () => {
    const agent = await start({ superAdmin: false });
    expect((await agent.get('/api/platform/admin/whoami').set(bearer(saToken()))).status).toBe(404);
    expect((await agent.get('/api/platform/admin/tenants')).status).toBe(404);
  });

  it('whoami shows the verified user, tenants lists the registry with branches', async () => {
    const agent = await start({ superAdmin: true });
    const me = await agent.get('/api/platform/admin/whoami').set(bearer(saToken()));
    expect(me.status).toBe(200);
    expect(JSON.stringify(me.body)).toContain(`platform:${UID}`);
    const list = await agent.get('/api/platform/admin/tenants').set(bearer(saToken()));
    expect(list.status).toBe(200);
    const body = JSON.stringify(list.body);
    expect(body).toContain('edunet-demo');
    expect(body).toContain('Branch A');
  });

  it('refuses no token, a wrong audience, a user-key signature, an unknown key, a version 1 user token', async () => {
    const agent = await start({ superAdmin: true, userTokens: true });
    const get = (h: Record<string, string>) => agent.get('/api/platform/admin/whoami').set(h);
    expect((await get({})).status).toBe(401);
    for (const aud of ['platform', 'lms'] as const) expect((await get(bearer(saToken({ aud })))).status).toBe(401);
    expect((await get(bearer(saToken({ key: otherPrivate })))).status).toBe(401);
    expect((await get(bearer(saToken({ kid: 'user-1', key: saPrivate })))).status).toBe(401);
    expect((await get(bearer(await signToken(userKey)))).status).toBe(401);
    expect((await get(bearer(saToken({ at: new Date(Date.now() - 3_600_000) })))).status).toBe(401);
  });

  it('a Super Admin token is refused on normal ERP routes (the user-token guard), signed by a Super Admin key or not', async () => {
    const agent = await start({ superAdmin: true, userTokens: true });
    const normal = (t: string) => agent.get('/api/platform/sample/departments').set(bearer(t));
    expect((await normal(saToken())).status).toBe(401);
    expect((await normal(saToken({ kid: 'user-1', key: userKey.privateKey as unknown as KeyObject }))).status).toBe(401);
  });

  it('a user token is not accepted by the Super Admin endpoints even though both live in the same key list', async () => {
    const agent = await start({ superAdmin: true, userTokens: true });
    const user = await signToken(userKey, { claims: { grants: [{ b: ['*'], p: ['*:all'] }], mods: ['erp.front_office'] } });
    expect((await agent.get('/api/platform/admin/tenants').set(bearer(user))).status).toBe(401);
    expect((await agent.get('/api/platform/sample/departments').set(bearer(user))).status).toBe(200);
  });

  it('answers 503 PLATFORM_UNAVAILABLE (not 401) when the platform keys cannot be fetched and none are cached', async () => {
    const agent = await start({ superAdmin: true });
    server.down = true;
    try {
      const res = await agent.get('/api/platform/admin/whoami').set(bearer(saToken()));
      expect(res.status).toBe(503);
      expect(JSON.stringify(res.body)).toContain('PLATFORM_UNAVAILABLE');
    } finally {
      server.down = false;
    }
  });

  describe('the shared contract vectors (aud = erp)', () => {
    const cases = vectors.cases.filter((c) => c.presentedAt === 'admin_route');
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    it.each(cases.map((c) => [c.name, c] as const))('%s', async (_n, c) => {
      const agent = await start({ superAdmin: true });
      const now = Math.floor(Date.now() / 1000);
      const claims: Record<string, unknown> = { ...example, iss: ISSUER, aud: 'erp', iat: now, exp: now + 900 };
      for (const [k, v] of Object.entries(c.claims as Record<string, unknown>)) {
        if (k === '__relative') for (const [rk, rv] of Object.entries(v as Record<string, number>)) claims[rk] = now + rv;
        else if (v === null) delete claims[k];
        else claims[k] = v;
      }
      if (claims.aud === '__OTHER_ADMIN_SERVICE__') claims.aud = 'platform';
      const keyFor = { super_admin_key: saPrivate, user_key: userKey.privateKey as unknown as KeyObject, unknown_key: otherPrivate, tampered: saPrivate }[c.signedWith as string] as KeyObject;
      const kid = { super_admin_key: 'sa-1', user_key: 'user-1', unknown_key: 'sa-unknown', tampered: 'sa-1' }[c.signedWith as string];
      const input = `${b64({ alg: 'RS256', typ: 'JWT', kid, ...((c as { header?: object }).header ?? {}) })}.${b64(claims)}`;
      let sig = sign('RSA-SHA256', Buffer.from(input), keyFor).toString('base64url');
      if (c.signedWith === 'tampered') sig = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
      const res = await agent.get('/api/platform/admin/whoami').set(bearer(`${input}.${sig}`));
      expect(res.status === 200).toBe(c.expect === 'accept');
      void SuperAdminTokenError;
    });
  });
});
