import { createSecretKey } from 'node:crypto';
import { SignJWT } from 'jose';
import { JwksServer, ISSUER, TID, TestKey, USER, baseClaims, makeKey, signToken, unsignedToken } from './testing/token-factory';
import { PlatformKeysUnavailableError, PlatformTokenError, PlatformTokenVerifier } from './platform-token.verifier';

describe('PlatformTokenVerifier (real keys over real HTTP)', () => {
  const server = new JwksServer();
  let key: TestKey;
  let other: TestKey;
  let url: string;
  let verifier: PlatformTokenVerifier;

  beforeAll(async () => {
    key = await makeKey('key-1');
    other = await makeKey('key-other');
    server.keys = [key];
    url = await server.start();
  });
  afterAll(() => server.stop());
  beforeEach(() => {
    server.down = false;
    verifier = PlatformTokenVerifier.fromConfig({ jwksUrl: url, issuer: ISSUER });
  });

  const rejects = async (token: string, reason?: RegExp) => {
    const err = await verifier.verify(token).then(
      () => null,
      (e) => e,
    );
    expect(err).toBeInstanceOf(PlatformTokenError);
    if (reason) expect(err.reason).toMatch(reason);
  };

  it('accepts a valid token and returns its claims', async () => {
    const claims = await verifier.verify(await signToken(key));
    expect(claims).toMatchObject({ ver: 1, iss: ISSUER, aud: 'erp', sub: USER, tid: TID, edition: 'COACHING', mods: ['erp.front_office'] });
    expect(claims.grants).toEqual([{ b: ['*'], p: ['erp.sample.view:all'] }]);
  });

  it('wrong audience (any other service) is refused', async () => {
    for (const aud of ['lms', 'bff', 'ai', 'erp2']) await rejects(await signToken(key, { aud }), /aud/);
  });

  it('wrong issuer is refused', async () => {
    await rejects(await signToken(key, { iss: 'https://evil.example' }), /iss/);
  });

  it('expired is refused, but 60 seconds of skew is allowed', async () => {
    await rejects(await signToken(key, { expiresInSeconds: 900, issuedAtOffset: -1020 }), /expired/);
    await expect(verifier.verify(await signToken(key, { expiresInSeconds: 900, issuedAtOffset: -930 }))).resolves.toBeDefined();
  });

  it('unknown kid is refused after looking at the keys', async () => {
    server.hits = 0;
    await rejects(await signToken(other), /unknown kid/);
    expect(server.hits).toBeGreaterThanOrEqual(1);
  });

  it('a key the cache does not know yet is not picked up inside the one-minute cooldown (no refetch storm)', async () => {
    const v = PlatformTokenVerifier.fromConfig({ jwksUrl: url, issuer: ISSUER });
    await v.verify(await signToken(key)); // keys cached: [key-1]
    server.keys = [key, other];
    server.hits = 0;
    for (let i = 0; i < 5; i++) await expect(v.verify(await signToken(other))).rejects.toBeInstanceOf(PlatformTokenError);
    expect(server.hits).toBeLessThanOrEqual(1);
    server.keys = [key];
  });

  it('unknown ver is refused', async () => {
    await rejects(await signToken(key, { claims: { ver: 2 } }), /ver/);
    await rejects(await signToken(key, { claims: { ver: '1' } }), /ver/);
    await rejects(await signToken(key, { claims: { ver: undefined } }), /ver/);
  });

  it('a bad signature (signed by another key under a known kid) is refused', async () => {
    await rejects(await signToken({ ...other, kid: key.kid }), /signature/);
  });

  it('a tampered payload is refused', async () => {
    const [h, , s] = (await signToken(key)).split('.');
    const forged = Buffer.from(JSON.stringify({ ...baseClaims(), iss: ISSUER, aud: 'erp', sub: USER, exp: Math.floor(Date.now() / 1000) + 900, mods: ['*'] })).toString('base64url');
    await rejects(`${h}.${forged}.${s}`, /signature/);
  });

  it('alg none is refused before any key is consulted', async () => {
    server.hits = 0;
    await rejects(unsignedToken(), /algorithm/);
    expect(server.hits).toBe(0);
  });

  it('a token signed with a shared secret (HS256) that names the platform issuer is refused and no key is consulted', async () => {
    server.hits = 0;
    const secret = createSecretKey(Buffer.from('the-erp-jwt-secret-the-erp-jwt-secret'));
    const hs = await new SignJWT({ ...baseClaims() })
      .setProtectedHeader({ alg: 'HS256', kid: key.kid })
      .setIssuer(ISSUER)
      .setAudience('erp')
      .setSubject(USER)
      .setExpirationTime('15m')
      .sign(secret);
    await rejects(hs, /algorithm HS256/);
    expect(server.hits).toBe(0);
  });

  it('a token without a kid is refused', async () => {
    await rejects(await signToken(key, { kid: null }), /kid/);
  });

  it.each([['empty', ''], ['one word', 'abc'], ['three junk parts', 'a.b.c'], ['too large', 'x'.repeat(9000)]])('garbage (%s) is refused', async (_n, t) => {
    await rejects(t);
  });

  it('a sub that is not a user reference is refused', async () => {
    await rejects(await signToken(key, { sub: 'someone' }), /sub/);
    await rejects(await signToken(key, { sub: 'lms_coaching:not-a-uuid' }), /sub/);
  });

  it.each([
    ['tid is not a uuid', { tid: 'abc' }, /tid/],
    ['edition unknown', { edition: 'UNIVERSITY' }, /edition/],
    ['mods not a list', { mods: 'erp.front_office' }, /mods/],
    ['grants not a list', { grants: {} }, /grants/],
    ['a grant with no branches', { grants: [{ b: [], p: ['erp.sample.view:all'] }] }, /grant/],
    ['a grant entry without a scope', { grants: [{ b: ['*'], p: ['erp.sample.view'] }] }, /grant/],
    ['a grant entry with an unknown scope', { grants: [{ b: ['*'], p: ['erp.sample.view:root'] }] }, /grant/],
  ])('malformed claims: %s', async (_n, claims, reason) => {
    await rejects(await signToken(key, { claims }), reason as RegExp);
  });

  it('keys that cannot be fetched are an infrastructure failure (503), not a bad token', async () => {
    server.down = true;
    const fresh = PlatformTokenVerifier.fromConfig({ jwksUrl: url, issuer: ISSUER });
    await expect(fresh.verify(await signToken(key))).rejects.toBeInstanceOf(PlatformKeysUnavailableError);
  });

  it('keys already cached keep working while the platform is down', async () => {
    const v = PlatformTokenVerifier.fromConfig({ jwksUrl: url, issuer: ISSUER });
    await v.verify(await signToken(key));
    server.down = true;
    await expect(v.verify(await signToken(key))).resolves.toBeDefined();
  });
});
