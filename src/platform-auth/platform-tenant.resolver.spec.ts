import { PlatformTenantResolver, PlatformTenantUnavailableError, RESOLVER_CACHE_TTL_MS } from './platform-tenant.resolver';
import { FakePlatformDb } from './testing/fake-platform-db';

describe('PlatformTenantResolver', () => {
  let db: FakePlatformDb;
  let resolver: PlatformTenantResolver;
  let clock: number;
  const PT = 'aaaaaaaa-0000-4000-8000-000000000001';

  beforeEach(() => {
    db = new FakePlatformDb();
    clock = 1_000_000;
    resolver = new PlatformTenantResolver(db as never);
    resolver.now = () => clock;
  });

  it('maps a platform tenant to the ERP institute and its branches by platform branch id', async () => {
    const t = db.addTenant({ platform_tenant_id: PT, institute_id: 'inst-erp-7' });
    const a = db.addBranch(t, { platform_branch_id: 'pb-a', code: 'A' });
    db.addBranch(t, { platform_branch_id: null, code: 'LEGACY' }); // a branch the platform does not know: not reachable by a token
    const got = await resolver.resolve(PT);
    expect(got).toMatchObject({ id: t.id, instituteId: 'inst-erp-7', status: 'ACTIVE' });
    expect([...got!.branches.keys()]).toEqual(['pb-a']);
    expect(got!.branches.get('pb-a')).toMatchObject({ id: a.id, code: 'A', status: 'ACTIVE' });
  });

  it('an unknown tenant is null, and that answer is cached too', async () => {
    expect(await resolver.resolve(PT)).toBeNull();
    expect(await resolver.resolve(PT)).toBeNull();
    expect(db.tenantQueries).toBe(1);
  });

  it('returns TRIAL and SUSPENDED as they are (the guard decides)', async () => {
    db.addTenant({ platform_tenant_id: PT, status: 'TRIAL' });
    expect((await resolver.resolve(PT))!.status).toBe('TRIAL');
    db.tenants[0].status = 'SUSPENDED';
    resolver.clear();
    expect((await resolver.resolve(PT))!.status).toBe('SUSPENDED');
  });

  it('caches for 60 seconds, then asks again (a new branch or a suspension arrives within a minute)', async () => {
    const t = db.addTenant({ platform_tenant_id: PT });
    await resolver.resolve(PT);
    db.addBranch(t, { platform_branch_id: 'pb-new' });
    clock += RESOLVER_CACHE_TTL_MS - 1;
    expect((await resolver.resolve(PT))!.branches.size).toBe(0);
    clock += 2;
    expect((await resolver.resolve(PT))!.branches.size).toBe(1);
    expect(db.tenantQueries).toBe(2);
  });

  it('concurrent lookups share one query', async () => {
    db.addTenant({ platform_tenant_id: PT });
    await Promise.all([resolver.resolve(PT), resolver.resolve(PT), resolver.resolve(PT)]);
    expect(db.tenantQueries).toBe(1);
  });

  it('a database failure is thrown as unavailable and never remembered', async () => {
    db.addTenant({ platform_tenant_id: PT });
    db.failing = true;
    await expect(resolver.resolve(PT)).rejects.toBeInstanceOf(PlatformTenantUnavailableError);
    db.failing = false;
    expect(await resolver.resolve(PT)).not.toBeNull();
  });

  it('invalidate drops one tenant at once', async () => {
    const t = db.addTenant({ platform_tenant_id: PT });
    await resolver.resolve(PT);
    t.status = 'SUSPENDED';
    resolver.invalidate(PT);
    expect((await resolver.resolve(PT))!.status).toBe('SUSPENDED');
  });
});
