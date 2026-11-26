import { TENANT_CACHE_MAX, TENANT_CACHE_TTL_MS, TenantRegistryService, TenantRegistryUnavailableError } from './tenant-registry.service';

function setup(rows: Record<string, string> = {}) {
  const findUnique = jest.fn(async ({ where }: { where: { institute_id: string } }) =>
    where.institute_id in rows ? { status: rows[where.institute_id] } : null,
  );
  const prisma = { erpTenant: { findUnique } };
  const registry = new TenantRegistryService(prisma as never);
  let now = 1_000_000;
  registry.now = () => now;
  return { registry, findUnique, advance: (ms: number) => (now += ms) };
}

describe('TenantRegistryService', () => {
  it('ACTIVE and TRIAL are ok (the platform gives tokens to both); SUSPENDED is suspended', async () => {
    const { registry } = setup({ a: 'ACTIVE', t: 'TRIAL', s: 'SUSPENDED' });
    expect(await registry.check('a')).toBe('ok');
    expect(await registry.check('t')).toBe('ok');
    expect(await registry.check('s')).toBe('suspended');
  });

  it('an institute that is not in the registry is not-registered', async () => {
    expect(await setup().registry.check('nobody')).toBe('not-registered');
  });

  it('compares the institute id exactly (case and spaces matter), as every other table does', async () => {
    const { registry } = setup({ School1: 'ACTIVE' });
    expect(await registry.check('School1')).toBe('ok');
    expect(await registry.check('school1')).toBe('not-registered');
    expect(await registry.check('School1 ')).toBe('not-registered');
  });

  describe('cache (60 seconds)', () => {
    it('asks the database once for repeated checks, for found and not-found alike', async () => {
      const { registry, findUnique } = setup({ a: 'ACTIVE' });
      for (let i = 0; i < 5; i++) await registry.check('a');
      for (let i = 0; i < 5; i++) await registry.check('ghost');
      expect(findUnique).toHaveBeenCalledTimes(2);
    });

    it('asks again after 60 seconds', async () => {
      const { registry, findUnique, advance } = setup({ a: 'ACTIVE' });
      await registry.check('a');
      advance(TENANT_CACHE_TTL_MS - 1);
      await registry.check('a');
      expect(findUnique).toHaveBeenCalledTimes(1);
      advance(2);
      await registry.check('a');
      expect(findUnique).toHaveBeenCalledTimes(2);
    });

    it('sees a status change once the cache has expired', async () => {
      const rows: Record<string, string> = { a: 'ACTIVE' };
      const { registry, advance } = setup(rows);
      expect(await registry.check('a')).toBe('ok');
      rows.a = 'SUSPENDED';
      expect(await registry.check('a')).toBe('ok'); // still cached
      advance(TENANT_CACHE_TTL_MS + 1);
      expect(await registry.check('a')).toBe('suspended');
    });

    it('invalidate() makes this process look again at once', async () => {
      const rows: Record<string, string> = {};
      const { registry } = setup(rows);
      expect(await registry.check('new')).toBe('not-registered');
      rows.new = 'ACTIVE';
      registry.invalidate('new');
      expect(await registry.check('new')).toBe('ok');
    });

    it('simultaneous checks of one institute share one query', async () => {
      const { registry, findUnique } = setup({ a: 'ACTIVE' });
      const results = await Promise.all(Array.from({ length: 20 }, () => registry.check('a')));
      expect(new Set(results)).toEqual(new Set(['ok']));
      expect(findUnique).toHaveBeenCalledTimes(1);
    });

    it('is bounded: a flood of different institute ids cannot grow it without limit', async () => {
      const { registry } = setup();
      for (let i = 0; i < TENANT_CACHE_MAX + 50; i++) await registry.check(`inst-${i}`);
      expect((registry as unknown as { cache: Map<string, unknown> }).cache.size).toBeLessThanOrEqual(TENANT_CACHE_MAX);
    });
  });

  describe('when the database fails', () => {
    it('throws TenantRegistryUnavailableError and does NOT remember the failure', async () => {
      const { registry, findUnique } = setup({ a: 'ACTIVE' });
      findUnique.mockRejectedValueOnce(new Error('connection lost'));
      await expect(registry.check('a')).rejects.toBeInstanceOf(TenantRegistryUnavailableError);
      expect(await registry.check('a')).toBe('ok'); // the next request asks again
      expect(findUnique).toHaveBeenCalledTimes(2);
    });

    it('an answer that was cached before the failure keeps being used until it expires', async () => {
      const { registry, findUnique } = setup({ a: 'ACTIVE' });
      await registry.check('a');
      findUnique.mockRejectedValue(new Error('down'));
      expect(await registry.check('a')).toBe('ok');
    });
  });
});
