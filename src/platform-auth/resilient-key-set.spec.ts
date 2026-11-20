import { exportJWK, generateKeyPair, SignJWT, jwtVerify } from 'jose';
import { LAST_GOOD_KEYS_MAX_AGE_MS, resilientKeySet } from './resilient-key-set';

describe('resilientKeySet (E4: last good platform keys kept for up to 24 h when a refresh fails)', () => {
  let jwks: { keys: unknown[] };
  let token: string;
  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] };
    token = await new SignJWT({ x: 1 }).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuedAt().setExpirationTime('1h').sign(privateKey);
  });

  function setup() {
    let t = 0;
    let up = true;
    let calls = 0;
    const logs: string[] = [];
    const fetchImpl = (async () => {
      calls++;
      if (!up) throw new Error('connect ECONNREFUSED');
      return { ok: true, status: 200, json: async () => jwks } as Response;
    }) as unknown as typeof fetch;
    const keys = resilientKeySet(new URL('http://platform.test/.well-known/jwks.json'), {
      cacheMs: 10 * 60_000, cooldownMs: 60_000, timeoutMs: 1000, fetchImpl, now: () => t,
      logger: { error: (m: string) => logs.push(m), warn: () => undefined, log: () => undefined } as never,
    });
    return { keys, logs, advance: (ms: number) => (t += ms), down: () => (up = false), upAgain: () => (up = true), calls: () => calls };
  }

  it('verifies with a fetched key set and reuses it within the cache time', async () => {
    const s = setup();
    await jwtVerify(token, s.keys);
    s.advance(5 * 60_000);
    await jwtVerify(token, s.keys);
    expect(s.calls()).toBe(1);
  });

  it('platform DOWN after the cache expired: keeps using the last good keys, and logs an ERROR', async () => {
    const s = setup();
    await jwtVerify(token, s.keys);
    s.down();
    s.advance(11 * 60_000);
    await expect(jwtVerify(token, s.keys)).resolves.toBeTruthy();
    expect(s.logs.join('\n')).toContain('PLATFORM KEYS COULD NOT BE REFRESHED');
  });

  it('still works 23 h later with the platform down, but NOT after 24 h', async () => {
    const s = setup();
    await jwtVerify(token, s.keys);
    s.down();
    s.advance(23 * 60 * 60_000);
    await expect(jwtVerify(token, s.keys)).resolves.toBeTruthy();
    s.advance(LAST_GOOD_KEYS_MAX_AGE_MS - 23 * 60 * 60_000 + 60_000);
    await expect(jwtVerify(token, s.keys)).rejects.toThrow('ECONNREFUSED'); // the verifier answers 503 for this
    expect(s.logs.join(' ')).toContain('PLATFORM KEYS UNAVAILABLE');
  });

  it('picks up fresh keys again once the platform is back', async () => {
    const s = setup();
    await jwtVerify(token, s.keys);
    s.down();
    s.advance(11 * 60_000);
    await jwtVerify(token, s.keys);
    s.upAgain();
    s.advance(2 * 60_000);
    await jwtVerify(token, s.keys);
    expect(s.calls()).toBe(3);
  });

  it('never fetched and the platform is down: no keys (the verifier answers 503)', async () => {
    const s = setup();
    s.down();
    await expect(jwtVerify(token, s.keys)).rejects.toThrow();
  });
});
