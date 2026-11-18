// IDENTICAL COPY of eddva-platform/src/super-admin/token/super-admin-token.ts (and of the LMS copy). Change all three together, and the contract first.
import { KeyObject, verify } from 'node:crypto';

/**
 * The Super Admin token (version 2): contracts/token/platform-token-super-admin.md.
 *
 * This file is pure (no framework, no I/O) so the LMS and the ERP carry an identical copy of the verifier.
 * A change here is a change to the contract and goes into eddva-contracts first.
 */
export const SUPER_ADMIN_TOKEN_VERSION = 2;
export const SUPER_ADMIN_TOKEN_TTL_SECONDS = 900;
export const SUPER_ADMIN_CLOCK_SKEW_SECONDS = 60;
export const SUPER_ADMIN_AUDIENCES = ['platform', 'lms', 'erp'] as const;
export type SuperAdminAudience = (typeof SUPER_ADMIN_AUDIENCES)[number];
export type Amr = ['pwd', 'otp'] | ['pwd', 'rec'];

export interface SuperAdminClaims {
  ver: 2;
  kind: 'super_admin';
  iss: string;
  aud: SuperAdminAudience;
  sub: string;
  sid: string;
  amr: Amr;
  iat: number;
  exp: number;
}

/** Why a token was refused. Logged and tested; the caller only ever sees "invalid or expired token". */
export class SuperAdminTokenError extends Error {
  constructor(public readonly reason: string) {
    super(`super admin token refused: ${reason}`);
  }
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SUB = new RegExp(`^platform:${UUID}$`);
const SID = new RegExp(`^${UUID}$`);
const CLAIM_NAMES = ['ver', 'kind', 'iss', 'aud', 'sub', 'sid', 'amr', 'iat', 'exp'];

export interface BuildClaimsInput {
  issuer: string;
  audience: SuperAdminAudience;
  userId: string;
  sessionId: string;
  amr: Amr;
  issuedAt: Date;
}

export function buildSuperAdminClaims(input: BuildClaimsInput): SuperAdminClaims {
  const iat = Math.floor(input.issuedAt.getTime() / 1000);
  return {
    ver: SUPER_ADMIN_TOKEN_VERSION,
    kind: 'super_admin',
    iss: input.issuer,
    aud: input.audience,
    sub: `platform:${input.userId}`,
    sid: input.sessionId,
    amr: input.amr,
    iat,
    exp: iat + SUPER_ADMIN_TOKEN_TTL_SECONDS,
  };
}

const b64url = (text: string) => Buffer.from(text, 'utf8').toString('base64url');

/** Header + payload + signature. `sign` receives "header.payload" and returns the base64url RS256 signature. */
export function encodeSuperAdminToken(claims: SuperAdminClaims, kid: string, sign: (signingInput: string) => string): string {
  const signingInput = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }))}.${b64url(JSON.stringify(claims))}`;
  return `${signingInput}.${sign(signingInput)}`;
}

export interface VerifyOptions {
  /** Must equal the token's "iss". */
  issuer: string;
  /** The service's own audience; a list is for the places that accept any admin audience (minting a token for another service). */
  audience: SuperAdminAudience | readonly SuperAdminAudience[];
  now: Date;
  /** The public key published under this key id, but ONLY if it is a Super Admin key (marked eddva_kind: super_admin). */
  publicKeyFor(kid: string): KeyObject | undefined;
}

function parseJson(part: string, what: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    throw new SuperAdminTokenError(`${what} is not JSON`);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new SuperAdminTokenError(`${what} is not an object`);
  return value as Record<string, unknown>;
}

/** Throws SuperAdminTokenError for anything wrong; returns the claims of a good token. Order follows the contract. */
export function verifySuperAdminToken(token: string, opts: VerifyOptions): SuperAdminClaims {
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) throw new SuperAdminTokenError('no usable token');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) throw new SuperAdminTokenError('not a compact JWT');
  const [h, p, s] = parts;

  const header = parseJson(h, 'header');
  if (header.alg !== 'RS256') throw new SuperAdminTokenError('only RS256 is accepted');
  const kid = header.kid;
  if (typeof kid !== 'string' || !kid.startsWith('sa-')) throw new SuperAdminTokenError('not a Super Admin key id');
  const key = opts.publicKeyFor(kid);
  if (!key) throw new SuperAdminTokenError('unknown or untrusted key id');
  let signatureOk = false;
  try {
    signatureOk = verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) throw new SuperAdminTokenError('bad signature');

  const c = parseJson(p, 'payload');
  const names = Object.keys(c);
  if (names.length !== CLAIM_NAMES.length || !CLAIM_NAMES.every((n) => names.includes(n))) throw new SuperAdminTokenError('unexpected or missing claims');
  if (c.ver !== SUPER_ADMIN_TOKEN_VERSION) throw new SuperAdminTokenError('wrong version');
  if (c.kind !== 'super_admin') throw new SuperAdminTokenError('wrong kind');
  if (c.iss !== opts.issuer) throw new SuperAdminTokenError('wrong issuer');
  const audiences: readonly string[] = Array.isArray(opts.audience) ? opts.audience : [opts.audience as string];
  if (typeof c.aud !== 'string' || !(SUPER_ADMIN_AUDIENCES as readonly string[]).includes(c.aud) || !audiences.includes(c.aud)) {
    throw new SuperAdminTokenError('wrong audience');
  }
  if (typeof c.sub !== 'string' || !SUB.test(c.sub)) throw new SuperAdminTokenError('bad subject');
  if (typeof c.sid !== 'string' || !SID.test(c.sid)) throw new SuperAdminTokenError('bad session id');
  const amr = c.amr;
  if (!Array.isArray(amr) || amr.length !== 2 || amr[0] !== 'pwd' || (amr[1] !== 'otp' && amr[1] !== 'rec')) throw new SuperAdminTokenError('both factors are required');
  if (!Number.isInteger(c.iat) || !Number.isInteger(c.exp)) throw new SuperAdminTokenError('bad times');
  const iat = c.iat as number;
  const exp = c.exp as number;
  const now = Math.floor(opts.now.getTime() / 1000);
  if (exp - iat <= 0 || exp - iat > SUPER_ADMIN_TOKEN_TTL_SECONDS) throw new SuperAdminTokenError('lifetime must be 1 to 900 seconds');
  if (iat > now + SUPER_ADMIN_CLOCK_SKEW_SECONDS) throw new SuperAdminTokenError('issued in the future');
  if (exp + SUPER_ADMIN_CLOCK_SKEW_SECONDS <= now) throw new SuperAdminTokenError('expired');

  return c as unknown as SuperAdminClaims;
}

/** Finds a bearer token in an Authorization header value ("Bearer <token>"); undefined for anything else. */
export function bearerToken(header: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return undefined;
  const m = /^Bearer ([^\s]+)$/i.exec(raw.trim());
  return m ? m[1] : undefined;
}
