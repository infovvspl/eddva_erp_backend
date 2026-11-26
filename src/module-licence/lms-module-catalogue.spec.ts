import {
  CATALOGUE_CACHE_MAX,
  CATALOGUE_FAILURE_BACKOFF_MS,
  CATALOGUE_STALE_MAX_MS,
  CATALOGUE_TTL_MS,
  LmsModuleCatalogue,
  ModuleCatalogueUnavailableError,
} from './lms-module-catalogue.service';

const CONFIG = { mode: 'enforce' as const, lms: { baseUrl: 'http://lms.test', key: 'secret-key' }, warnings: [] };

function reply(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

describe('LmsModuleCatalogue', () => {
  let clock: number;
  let calls: { url: string; headers: Record<string, string> }[];
  let answer: () => Promise<Response>;
  let catalogue: LmsModuleCatalogue;

  beforeEach(() => {
    clock = 1_000_000;
    calls = [];
    answer = async () => reply(200, { data: ['/hostel', '/library'] });
    catalogue = new LmsModuleCatalogue(CONFIG);
    catalogue.now = () => clock;
    catalogue.fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, headers: init.headers });
      return answer();
    }) as unknown as typeof fetch;
  });

  it('asks the LMS with the internal key and the institute, and returns the paths', async () => {
    const r = await catalogue.enabledPaths('school a/1');
    expect([...r.paths].sort()).toEqual(['/hostel', '/library']);
    expect(r.source).toBe('fresh');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://lms.test/internal/erp/modules?instituteId=school%20a%2F1');
    expect(calls[0].headers).toEqual({ 'x-internal-key': 'secret-key' });
  });

  it('caches for 5 minutes per institute, then asks again', async () => {
    await catalogue.enabledPaths('a');
    clock += CATALOGUE_TTL_MS - 1;
    expect((await catalogue.enabledPaths('a')).source).toBe('cache');
    expect(calls).toHaveLength(1);
    await catalogue.enabledPaths('b'); // another institute is its own entry
    expect(calls).toHaveLength(2);
    clock += 2;
    expect((await catalogue.enabledPaths('a')).source).toBe('fresh');
    expect(calls).toHaveLength(3);
  });

  it('concurrent lookups of one institute share one call', async () => {
    let release!: () => void;
    answer = () => new Promise((r) => (release = () => r(reply(200, { data: ['/hostel'] }))));
    const lookups = [catalogue.enabledPaths('a'), catalogue.enabledPaths('a'), catalogue.enabledPaths('a')];
    await Promise.resolve();
    release();
    const results = await Promise.all(lookups);
    expect(calls).toHaveLength(1);
    expect(results.map((r) => [...r.paths])).toEqual([['/hostel'], ['/hostel'], ['/hostel']]);
  });

  it('an empty list is a real answer ("nothing is enabled"), and is cached like any other', async () => {
    answer = async () => reply(200, { data: [] });
    expect([...(await catalogue.enabledPaths('a')).paths]).toEqual([]);
    expect((await catalogue.enabledPaths('a')).source).toBe('cache');
    expect(calls).toHaveLength(1);
  });

  describe('when the LMS cannot be reached', () => {
    const down = async (): Promise<Response> => {
      throw new Error('connect ECONNREFUSED');
    };

    it('uses a cached list while the LMS is down, up to 24 hours old, and says it is stale', async () => {
      await catalogue.enabledPaths('a');
      clock += CATALOGUE_TTL_MS + 1;
      answer = down;
      const r = await catalogue.enabledPaths('a');
      expect(r.source).toBe('stale');
      expect([...r.paths]).toEqual(['/hostel', '/library']);
      expect(r.ageMs).toBe(CATALOGUE_TTL_MS + 1);
    });

    it('with nothing cached it is unavailable (503), never an empty list and never "allowed"', async () => {
      answer = down;
      await expect(catalogue.enabledPaths('a')).rejects.toBeInstanceOf(ModuleCatalogueUnavailableError);
    });

    it('a list older than 24 hours is not trusted', async () => {
      await catalogue.enabledPaths('a');
      clock += CATALOGUE_STALE_MAX_MS + 1;
      answer = down;
      await expect(catalogue.enabledPaths('a')).rejects.toBeInstanceOf(ModuleCatalogueUnavailableError);
    });

    it.each([
      ['an error status', async () => reply(500, {})],
      ['a 401', async () => reply(401, {})],
      ['an answer that is not JSON', async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }) as unknown as Response],
      ['an answer without a list', async () => reply(200, { data: null })],
      ['an answer that is a list of something else', async () => reply(200, { data: [1, 2] })],
      ['an object instead of a list', async () => reply(200, { data: { '/hostel': true } })],
    ])('%s is a failure, not an empty list', async (_n, bad) => {
      answer = bad;
      await expect(catalogue.enabledPaths('a')).rejects.toBeInstanceOf(ModuleCatalogueUnavailableError);
    });

    it('leaves the LMS alone for 10 seconds after a failure, then tries again', async () => {
      answer = down;
      await expect(catalogue.enabledPaths('a')).rejects.toBeInstanceOf(ModuleCatalogueUnavailableError);
      await expect(catalogue.enabledPaths('a')).rejects.toBeInstanceOf(ModuleCatalogueUnavailableError);
      expect(calls).toHaveLength(1);
      clock += CATALOGUE_FAILURE_BACKOFF_MS + 1;
      answer = async () => reply(200, { data: ['/hostel'] });
      expect((await catalogue.enabledPaths('a')).source).toBe('fresh');
      expect(calls).toHaveLength(2);
    });

    it('during the back-off a stale list is still served', async () => {
      await catalogue.enabledPaths('a');
      clock += CATALOGUE_TTL_MS + 1;
      answer = down;
      await catalogue.enabledPaths('a');
      const before = calls.length;
      expect((await catalogue.enabledPaths('a')).source).toBe('stale');
      expect(calls).toHaveLength(before);
    });

    it('one institute failing does not affect another', async () => {
      answer = down;
      await expect(catalogue.enabledPaths('a')).rejects.toBeInstanceOf(ModuleCatalogueUnavailableError);
      answer = async () => reply(200, { data: ['/hostel'] });
      expect((await catalogue.enabledPaths('b')).source).toBe('fresh');
    });

    it('a failure is not remembered as a list: the next success replaces everything', async () => {
      answer = down;
      await expect(catalogue.enabledPaths('a')).rejects.toBeInstanceOf(ModuleCatalogueUnavailableError);
      clock += CATALOGUE_FAILURE_BACKOFF_MS + 1;
      answer = async () => reply(200, { data: ['/canteen'] });
      expect([...(await catalogue.enabledPaths('a')).paths]).toEqual(['/canteen']);
    });
  });

  it('when the LMS is not configured every lookup is unavailable', async () => {
    const none = new LmsModuleCatalogue({ mode: 'log', lms: null, warnings: [] });
    await expect(none.enabledPaths('a')).rejects.toBeInstanceOf(ModuleCatalogueUnavailableError);
  });

  it('the cache is bounded: the oldest institute goes first', async () => {
    for (let i = 0; i < CATALOGUE_CACHE_MAX + 5; i++) await catalogue.enabledPaths(`i${i}`);
    calls.length = 0;
    expect((await catalogue.enabledPaths('i0')).source).toBe('fresh'); // evicted, asked again
    expect((await catalogue.enabledPaths(`i${CATALOGUE_CACHE_MAX + 4}`)).source).toBe('cache');
  });

  it('invalidate forgets one institute at once', async () => {
    await catalogue.enabledPaths('a');
    catalogue.invalidate('a');
    expect((await catalogue.enabledPaths('a')).source).toBe('fresh');
    expect(calls).toHaveLength(2);
  });
});
