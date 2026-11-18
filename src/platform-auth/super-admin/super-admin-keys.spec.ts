import { KeyObject, generateKeyPairSync, sign } from 'node:crypto';
import { SuperAdminKeyStore, SuperAdminKeysUnavailableError, SuperAdminVerifier, peekSuperAdminKid } from './super-admin-keys';
import { SuperAdminTokenError, buildSuperAdminClaims, encodeSuperAdminToken } from './super-admin-token';

const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = (key: KeyObject, kid: string, extra: Record<string, unknown> = {}) => ({ ...key.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256', ...extra });
const ISSUER = 'https://platform.test';
const UID = '7d3f0a52-91c4-4e6b-8a1d-2c5b9e4f7a30';
const SID = 'c1f4a6e8-3b52-47d9-9e0a-6d8b1f2c4a75';

function fakeFetch(handler: () => { status?: number; keys?: unknown[]; throws?: boolean }) {
  let calls = 0;
  const impl = (async () => {
    calls += 1;
    const r = handler();
    if (r.throws) throw new Error('network down');
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => ({ keys: r.keys ?? [] }) };
  }) as unknown as typeof fetch;
  return { impl, calls: () => calls };
}

describe('Super Admin key store', () => {
  const sa = pair();
  const user = pair();
  let t = 1_000_000;
  const now = () => t;
  const keys = () => [jwk(sa.publicKey, 'sa-1', { eddva_kind: 'super_admin' }), jwk(user.publicKey, 'user-1'), jwk(user.publicKey, 'sa-fake')];

  beforeEach(() => {
    t = 1_000_000;
  });

  it('keeps only keys marked super_admin whose id starts with sa-; a user key in the same JWKS is never kept', async () => {
    const f = fakeFetch(() => ({ keys: keys() }));
    const store = new SuperAdminKeyStore('http://platform/jwks', { fetchImpl: f.impl, now });
    await store.ensure('sa-1');
    expect(store.publicKeyFor('sa-1')).toBeDefined();
    expect(store.publicKeyFor('user-1')).toBeUndefined();
    expect(store.publicKeyFor('sa-fake')).toBeUndefined(); // sa- prefix but not marked
  });

  it('fetches once and serves from memory for 10 minutes, then fetches again', async () => {
    const f = fakeFetch(() => ({ keys: keys() }));
    const store = new SuperAdminKeyStore('http://platform/jwks', { fetchImpl: f.impl, now });
    await store.ensure('sa-1');
    await store.ensure('sa-1');
    t += 9 * 60_000;
    await store.ensure('sa-1');
    expect(f.calls()).toBe(1);
    t += 2 * 60_000;
    await store.ensure('sa-1');
    expect(f.calls()).toBe(2);
  });

  it('an unknown key id fetches again, but at most once a minute', async () => {
    const f = fakeFetch(() => ({ keys: keys() }));
    const store = new SuperAdminKeyStore('http://platform/jwks', { fetchImpl: f.impl, now });
    await store.ensure('sa-1');
    await store.ensure('sa-new');
    await store.ensure('sa-new');
    expect(f.calls()).toBe(1); // inside the cooldown
    t += 61_000;
    await store.ensure('sa-new');
    expect(f.calls()).toBe(2);
  });

  it('with nothing cached, a failed fetch is "keys unavailable" (503), and the next call tries again', async () => {
    let down = true;
    const f = fakeFetch(() => (down ? { throws: true } : { keys: keys() }));
    const store = new SuperAdminKeyStore('http://platform/jwks', { fetchImpl: f.impl, now });
    await expect(store.ensure('sa-1')).rejects.toBeInstanceOf(SuperAdminKeysUnavailableError);
    down = false;
    await store.ensure('sa-1');
    expect(store.publicKeyFor('sa-1')).toBeDefined();
  });

  it('a failed refresh keeps the keys already held', async () => {
    let down = false;
    const f = fakeFetch(() => (down ? { status: 500 } : { keys: keys() }));
    const store = new SuperAdminKeyStore('http://platform/jwks', { fetchImpl: f.impl, now });
    await store.ensure('sa-1');
    down = true;
    t += 11 * 60_000;
    await store.ensure('sa-1');
    expect(store.publicKeyFor('sa-1')).toBeDefined();
  });

  it('peekSuperAdminKid reads only a Super Admin key id, so a stranger token never makes us call the platform', () => {
    const header = (o: unknown) => `${Buffer.from(JSON.stringify(o)).toString('base64url')}.x.y`;
    expect(peekSuperAdminKid(header({ alg: 'RS256', kid: 'sa-1' }))).toBe('sa-1');
    expect(peekSuperAdminKid(header({ alg: 'RS256', kid: 'user-1' }))).toBeUndefined();
    expect(peekSuperAdminKid(header({ alg: 'RS256' }))).toBeUndefined();
    for (const bad of ['', 'abc', '!!!.x.y', 'x'.repeat(5000)]) expect(peekSuperAdminKid(bad)).toBeUndefined();
  });

  it('the verifier checks a token end to end, and does not call the platform for a token that names no Super Admin key', async () => {
    const f = fakeFetch(() => ({ keys: keys() }));
    const store = new SuperAdminKeyStore('http://platform/jwks', { fetchImpl: f.impl, now });
    const at = new Date(t);
    const verifier = new SuperAdminVerifier(ISSUER, 'lms', store, () => at);
    const claims = buildSuperAdminClaims({ issuer: ISSUER, audience: 'lms', userId: UID, sessionId: SID, amr: ['pwd', 'otp'], issuedAt: at });
    const good = encodeSuperAdminToken(claims, 'sa-1', (i) => sign('RSA-SHA256', Buffer.from(i), sa.privateKey).toString('base64url'));
    expect((await verifier.verify(good)).sub).toBe(`platform:${UID}`);

    const callsBefore = f.calls();
    const userSigned = encodeSuperAdminToken(claims, 'user-1', (i) => sign('RSA-SHA256', Buffer.from(i), user.privateKey).toString('base64url'));
    await expect(verifier.verify(userSigned)).rejects.toBeInstanceOf(SuperAdminTokenError);
    await expect(verifier.verify('garbage')).rejects.toBeInstanceOf(SuperAdminTokenError);
    expect(f.calls()).toBe(callsBefore);

    // signed by a user key but carrying an sa- id: the key store does not have it, so it is refused
    const forged = encodeSuperAdminToken(claims, 'sa-fake', (i) => sign('RSA-SHA256', Buffer.from(i), user.privateKey).toString('base64url'));
    await expect(verifier.verify(forged)).rejects.toThrow(/unknown or untrusted key id/);
  });
});
