import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { KeyLike, SignJWT, exportJWK, generateKeyPair } from 'jose';

export const ISSUER = 'https://platform.test';
export const TID = '11111111-2222-4333-8444-555555555555';
export const USER = 'lms_coaching:6f1c2d0e-3b7a-4c58-9e21-5a4d7b8c9f10';

export interface TestKey {
  kid: string;
  privateKey: KeyLike;
  jwk: Record<string, unknown>;
}

export async function makeKey(kid: string): Promise<TestKey> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  return { kid, privateKey, jwk };
}

/** A real HTTP server on 127.0.0.1 publishing a JWKS, whose key set the test can change. */
export class JwksServer {
  private server!: Server;
  keys: TestKey[] = [];
  hits = 0;
  down = false;

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      this.hits += 1;
      if (this.down) {
        res.statusCode = 500;
        res.end('down');
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: this.keys.map((k) => k.jwk) }));
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/.well-known/jwks.json`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}

export interface TokenOptions {
  claims?: Record<string, unknown>;
  alg?: string;
  kid?: string | null;
  iss?: string;
  aud?: string;
  sub?: string;
  expiresInSeconds?: number;
  issuedAtOffset?: number;
}

export const baseClaims = (): Record<string, unknown> => ({
  ver: 1,
  tid: TID,
  edition: 'COACHING',
  mods: ['erp.front_office'],
  grants: [{ b: ['*'], p: ['erp.sample.view:all'] }],
});

/** Signs a platform-shaped token with a test key. Every field can be overridden to build a wrong one. */
export async function signToken(key: TestKey, o: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000) + (o.issuedAtOffset ?? 0);
  const jwt = new SignJWT({ ...baseClaims(), ...o.claims })
    .setProtectedHeader({ alg: (o.alg ?? 'RS256') as 'RS256', ...(o.kid === null ? {} : { kid: o.kid ?? key.kid }) })
    .setIssuer(o.iss ?? ISSUER)
    .setAudience(o.aud ?? 'erp')
    .setSubject(o.sub ?? USER)
    .setIssuedAt(now)
    .setExpirationTime(now + (o.expiresInSeconds ?? 900));
  return jwt.sign(key.privateKey);
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** A token with the header and payload of a platform token and no signature at all (alg: none). */
export function unsignedToken(claims: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ ...baseClaims(), iss: ISSUER, aud: 'erp', sub: USER, iat: now, exp: now + 900, ...claims })}.`;
}
