import { KeyObject, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SUPER_ADMIN_TOKEN_TTL_SECONDS,
  SuperAdminAudience,
  SuperAdminTokenError,
  bearerToken,
  buildSuperAdminClaims,
  encodeSuperAdminToken,
  verifySuperAdminToken,
} from './super-admin-token';

const contracts = (p: string) => join(__dirname, '..', 'contract', p.replace('token/', ''));
const example = JSON.parse(readFileSync(contracts('token/platform-token-super-admin.example.json'), 'utf8'));
const vectors = JSON.parse(readFileSync(contracts('token/super-admin-vectors.json'), 'utf8')) as {
  cases: { name: string; claims: Record<string, unknown>; header?: Record<string, unknown>; signedWith: string; presentedAt: string; expect: 'accept' | 'reject' }[];
};

const rsa = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const saPair = rsa();
const userPair = rsa();
const otherPair = rsa();
const ISSUER = example.iss as string;
const NOW = new Date('2026-12-01T09:30:00Z');
const nowSec = Math.floor(NOW.getTime() / 1000);

const KIDS: Record<string, { kid: string; key: KeyObject }> = {
  super_admin_key: { kid: 'sa-test-1', key: saPair.privateKey },
  user_key: { kid: 'user-key-1', key: userPair.privateKey },
  unknown_key: { kid: 'sa-unknown', key: otherPair.privateKey },
  tampered: { kid: 'sa-test-1', key: saPair.privateKey },
};
/** What a verifier is configured with: only the Super Admin key. */
const trusted = (kid: string): KeyObject | undefined => (kid === 'sa-test-1' ? saPair.publicKey : undefined);

function buildToken(c: (typeof vectors.cases)[number], audience: SuperAdminAudience): string {
  const claims: Record<string, unknown> = { ...example, aud: audience, iat: nowSec, exp: nowSec + SUPER_ADMIN_TOKEN_TTL_SECONDS };
  for (const [k, v] of Object.entries(c.claims)) {
    if (k === '__relative') {
      for (const [rk, rv] of Object.entries(v as Record<string, number>)) claims[rk] = nowSec + rv;
    } else if (v === null) {
      delete claims[k];
    } else {
      claims[k] = v;
    }
  }
  if (c.claims.aud === '__OTHER_ADMIN_SERVICE__') claims.aud = audience === 'platform' ? 'lms' : 'platform';
  const { kid, key } = KIDS[c.signedWith];
  const header = { alg: 'RS256', typ: 'JWT', kid, ...(c.header ?? {}) };
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const input = `${b64(header)}.${b64(claims)}`;
  let signature = sign('RSA-SHA256', Buffer.from(input), key).toString('base64url');
  if (c.signedWith === 'tampered') signature = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
  return `${input}.${signature}`;
}

describe('Super Admin token (version 2)', () => {
  it('the contract example is what the code builds', () => {
    const built = buildSuperAdminClaims({ issuer: ISSUER, audience: 'lms', userId: example.sub.slice(9), sessionId: example.sid, amr: ['pwd', 'otp'], issuedAt: new Date(example.iat * 1000) });
    expect(built).toEqual(example);
  });

  describe('contract vectors, as the platform checks them on /admin (aud = platform)', () => {
    const adminCases = vectors.cases.filter((c) => c.presentedAt === 'admin_route');
    it('the vector file is not empty and has accepting and refusing cases', () => {
      expect(adminCases.length).toBeGreaterThan(10);
      expect(adminCases.some((c) => c.expect === 'accept')).toBe(true);
      expect(adminCases.some((c) => c.expect === 'reject')).toBe(true);
    });
    it.each(adminCases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
      const token = buildToken(c, 'platform');
      const run = () => verifySuperAdminToken(token, { issuer: ISSUER, audience: 'platform', now: NOW, publicKeyFor: trusted });
      if (c.expect === 'accept') expect(run()).toMatchObject({ ver: 2, kind: 'super_admin', aud: 'platform' });
      else expect(run).toThrow(SuperAdminTokenError);
    });
  });

  it('a token for the LMS is not accepted where the audience is platform, and the other way round', () => {
    const lms = encodeSuperAdminToken(buildSuperAdminClaims({ issuer: ISSUER, audience: 'lms', userId: example.sub.slice(9), sessionId: example.sid, amr: ['pwd', 'rec'], issuedAt: NOW }), 'sa-test-1', (i) =>
      sign('RSA-SHA256', Buffer.from(i), saPair.privateKey).toString('base64url'),
    );
    const base = { issuer: ISSUER, now: NOW, publicKeyFor: trusted };
    expect(() => verifySuperAdminToken(lms, { ...base, audience: 'platform' })).toThrow(/wrong audience/);
    expect(verifySuperAdminToken(lms, { ...base, audience: 'lms' }).amr).toEqual(['pwd', 'rec']);
    expect(verifySuperAdminToken(lms, { ...base, audience: ['platform', 'lms', 'erp'] }).aud).toBe('lms');
  });

  it('allows 60 seconds of clock difference and not more', () => {
    const token = encodeSuperAdminToken(buildSuperAdminClaims({ issuer: ISSUER, audience: 'platform', userId: example.sub.slice(9), sessionId: example.sid, amr: ['pwd', 'otp'], issuedAt: NOW }), 'sa-test-1', (i) =>
      sign('RSA-SHA256', Buffer.from(i), saPair.privateKey).toString('base64url'),
    );
    const at = (s: number) => verifySuperAdminToken(token, { issuer: ISSUER, audience: 'platform', now: new Date(NOW.getTime() + s * 1000), publicKeyFor: trusted });
    expect(() => at(-60)).not.toThrow();
    expect(() => at(-61)).toThrow(/future/);
    expect(() => at(900 + 59)).not.toThrow();
    expect(() => at(900 + 60)).toThrow(/expired/);
  });

  it('refuses garbage without throwing anything but SuperAdminTokenError', () => {
    for (const bad of ['', 'abc', 'a.b', 'a.b.c', '..', 'x'.repeat(5000), `${'a'.repeat(10)}.${'b'.repeat(10)}.${'c'.repeat(10)}`]) {
      expect(() => verifySuperAdminToken(bad, { issuer: ISSUER, audience: 'platform', now: NOW, publicKeyFor: trusted })).toThrow(SuperAdminTokenError);
    }
  });

  it('bearerToken reads only a well-formed Bearer header', () => {
    expect(bearerToken('Bearer abc.def.ghi')).toBe('abc.def.ghi');
    expect(bearerToken('bearer abc')).toBe('abc');
    for (const bad of [undefined, '', 'Basic abc', 'Bearer', 'Bearer a b', 'abc']) expect(bearerToken(bad)).toBeUndefined();
  });
});
