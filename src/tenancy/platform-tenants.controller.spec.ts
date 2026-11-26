import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PlatformServiceKeyGuard } from './platform-service-key.guard';
import { PlatformTenantsController } from './platform-tenants.controller';
import { PlatformTenantsService } from './platform-tenants.service';
import { TENANCY_CONFIG, TenancyConfig } from './tenancy.config';
import { TenantRegistryService } from './tenant-registry.service';
import { FakePrisma } from './testing/fake-prisma';
import { PrismaService } from '../prisma/prisma.service';

const KEY = 'a-service-key-of-24-chars-or-more';
const T1 = '0b8e7a52-61d4-4c0f-8a3e-2f6d9c1b4e77';
const B1 = 'a3f5c9d2-7e14-4b86-90ac-1d2e3f4a5b6c';
const good = {
  platformTenantId: T1,
  instituteId: 'edunet',
  slug: 'edunet',
  name: 'EduNet',
  edition: 'COACHING',
  status: 'TRIAL',
  branches: [{ platformBranchId: B1, name: 'Main branch', code: 'MAIN' }],
};

async function app(config: Partial<TenancyConfig> = {}): Promise<{ app: INestApplication; db: FakePrisma }> {
  const db = new FakePrisma();
  const moduleRef = await Test.createTestingModule({
    controllers: [PlatformTenantsController],
    providers: [
      { provide: TENANCY_CONFIG, useValue: { tenantCheck: 'off', platformSync: true, serviceKey: KEY, ...config } },
      { provide: PrismaService, useValue: db },
      { provide: TenantRegistryService, useValue: { invalidate: jest.fn() } },
      PlatformTenantsService,
      PlatformServiceKeyGuard,
    ],
  }).compile();
  const nest = moduleRef.createNestApplication();
  // the same pipe the ERP uses in main.ts
  nest.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false, transformOptions: { enableImplicitConversion: true } }));
  await nest.init();
  return { app: nest, db };
}

describe('POST /internal/platform/tenants', () => {
  let current: INestApplication | undefined;
  afterEach(async () => {
    await current?.close();
    current = undefined;
  });
  const open = async (config: Partial<TenancyConfig> = {}) => {
    const a = await app(config);
    current = a.app;
    return a;
  };
  const post = (a: INestApplication, headers: Record<string, string>, payload: unknown) =>
    request(a.getHttpServer()).post('/internal/platform/tenants').set(headers).send(payload as object);

  it('is a 404 while ERP_PLATFORM_SYNC is off, even with the right key', async () => {
    const { app: a } = await open({ platformSync: false });
    expect((await post(a, { 'x-service-key': KEY }, good)).status).toBe(404);
    expect((await post(a, {}, good)).status).toBe(404);
  });

  it('is a 401 without the key, with a wrong key, or with INTERNAL_API_KEY-style headers', async () => {
    const { app: a, db } = await open();
    expect((await post(a, {}, good)).status).toBe(401);
    expect((await post(a, { 'x-service-key': 'nope' }, good)).status).toBe(401);
    expect((await post(a, { 'x-internal-key': KEY }, good)).status).toBe(401);
    expect(db.tenants.rows).toHaveLength(0);
  });

  it('registers a tenant and its branches with the key, answering 200 with the created ids', async () => {
    const { app: a, db } = await open();
    const res = await post(a, { 'x-service-key': KEY }, good);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ created: true, changed: true, tenant: { instituteId: 'edunet', platformTenantId: T1 }, branches: [{ code: 'MAIN', created: true }] });
    expect(db.tenants.rows).toHaveLength(1);
    expect(db.branches.rows).toHaveLength(1);
  });

  it('is idempotent over HTTP: the same call again is 200 with changed false', async () => {
    const { app: a, db } = await open();
    await post(a, { 'x-service-key': KEY }, good);
    const again = await post(a, { 'x-service-key': KEY }, good);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ created: false, changed: false });
    expect(db.tenants.rows).toHaveLength(1);
  });

  it.each([
    ['a missing instituteId', { ...good, instituteId: undefined }],
    ['an empty instituteId', { ...good, instituteId: '' }],
    ['a platform tenant id that is not a uuid', { ...good, platformTenantId: 'not-a-uuid' }],
    ['an unknown edition', { ...good, edition: 'UNIVERSITY' }],
    ['an unknown status', { ...good, status: 'DELETED' }],
    ['a name that is too short', { ...good, name: 'x' }],
    ['a bad slug', { ...good, slug: 'Bad Slug' }],
    ['a bad branch code', { ...good, branches: [{ platformBranchId: B1, name: 'Main', code: 'lower case' }] }],
    ['a branch id that is not a uuid', { ...good, branches: [{ platformBranchId: 'x', name: 'Main', code: 'MAIN' }] }],
    ['an unknown branch status', { ...good, branches: [{ platformBranchId: B1, name: 'Main', code: 'MAIN', status: 'GONE' }] }],
    ['branches that are not a list', { ...good, branches: 'MAIN' }],
  ])('refuses %s with 400 and writes nothing', async (_name, payload) => {
    const { app: a, db } = await open();
    const res = await post(a, { 'x-service-key': KEY }, payload);
    expect(res.status).toBe(400);
    expect(db.tenants.rows).toHaveLength(0);
  });

  it('answers 409 for a conflict (an institute linked to another platform tenant), not 500', async () => {
    const { app: a } = await open();
    await post(a, { 'x-service-key': KEY }, good);
    const res = await post(a, { 'x-service-key': KEY }, { ...good, platformTenantId: '11111111-2222-4333-8444-555555555555' });
    expect(res.status).toBe(409);
  });

  it('the key is checked before the body, so an unauthorised caller learns nothing from validation errors', async () => {
    const { app: a } = await open();
    const res = await post(a, { 'x-service-key': 'nope' }, { nonsense: true });
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.body)).not.toMatch(/instituteId|platformTenantId/);
  });
});

describe('GET /internal/platform/tenants/:platformTenantId (read-only, for the platform "In the ERP" panel)', () => {
  let current: INestApplication | undefined;
  afterEach(async () => {
    await current?.close();
    current = undefined;
  });
  const open = async (config: Partial<TenancyConfig> = {}) => {
    const a = await app(config);
    current = a.app;
    return a;
  };
  const get = (a: INestApplication, headers: Record<string, string>, id = T1) => request(a.getHttpServer()).get(`/internal/platform/tenants/${id}`).set(headers);

  it('is a 404 while ERP_PLATFORM_SYNC is off, and a 401 without the right key', async () => {
    expect((await get((await open({ platformSync: false })).app, { 'x-service-key': KEY })).status).toBe(404);
    await current!.close();
    current = undefined;
    const { app: a } = await open();
    expect((await get(a, {})).status).toBe(401);
    expect((await get(a, { 'x-service-key': 'nope' })).status).toBe(401);
  });

  it('is a 404 for a tenant the ERP does not have, and a 400 for an id that is not a uuid', async () => {
    const { app: a } = await open();
    expect((await get(a, { 'x-service-key': KEY })).status).toBe(404);
    expect((await get(a, { 'x-service-key': KEY }, 'edunet')).status).toBe(400);
  });

  it('answers the synced modules (sorted), when they were synced and the branch counts, and changes nothing', async () => {
    const { app: a, db } = await open();
    await request(a.getHttpServer()).post('/internal/platform/tenants').set({ 'x-service-key': KEY }).send(good);
    const t = db.tenants.rows[0];
    t.enabled_modules = ['erp.sales', 'erp.admission'];
    t.modules_synced_at = new Date('2026-11-20T07:40:08.000Z');
    db.branches.create({ tenant_id: t.id, name: 'Old', code: 'OLD', status: 'CLOSED' });
    const before = JSON.stringify([db.tenants.rows, db.branches.rows]);
    const res = await get(a, { 'x-service-key': KEY });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      instituteId: 'edunet', slug: 'edunet', name: 'EduNet', edition: 'COACHING', status: 'TRIAL',
      enabledModules: ['erp.admission', 'erp.sales'], modulesSyncedAt: '2026-11-20T07:40:08.000Z', branches: { total: 2, active: 1 },
    });
    expect(JSON.stringify([db.tenants.rows, db.branches.rows])).toBe(before);
  });

  it('says null for a tenant whose modules were never synced', async () => {
    const { app: a } = await open();
    await request(a.getHttpServer()).post('/internal/platform/tenants').set({ 'x-service-key': KEY }).send(good);
    const res = await get(a, { 'x-service-key': KEY });
    expect(res.body).toMatchObject({ enabledModules: null, modulesSyncedAt: null, branches: { total: 1, active: 1 } });
  });
});
