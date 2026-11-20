import { JWTPayload, JWTVerifyGetKey, decodeProtectedHeader, errors, jwtVerify } from 'jose';
import { resilientKeySet } from './resilient-key-set';
import { Grant } from './authorize';

/** The token is not acceptable (bad signature, expired, wrong audience, unknown version, ...). Always a 401. */
export class PlatformTokenError extends Error {
  constructor(readonly reason: string) {
    super(`platform token rejected: ${reason}`);
  }
}

/** The platform's keys could not be fetched and none are cached: the token cannot be judged (503, not 401). */
export class PlatformKeysUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`platform keys unavailable: ${(cause as Error)?.message ?? cause}`);
  }
}

/** The claims of a platform token, version 1 (token/platform-token.md), after they were checked. */
export interface PlatformClaims {
  ver: 1;
  iss: string;
  aud: 'erp';
  sub: string;
  tid: string;
  edition: 'SCHOOL' | 'COACHING';
  mods: string[];
  grants: Grant[];
  iat: number;
  exp: number;
}

export const PLATFORM_AUDIENCE = 'erp';
export const TOKEN_VERSION = 1;
/** The contract's token budget is 6,144 bytes; anything much larger is not ours and is not even parsed. */
export const MAX_TOKEN_LENGTH = 8192;
/** Verifiers allow 60 seconds of skew on iat and exp. */
export const CLOCK_SKEW_SECONDS = 60;
/** Keys are cached for up to 10 minutes; an unknown kid refetches them, at most once a minute. */
export const JWKS_CACHE_MS = 10 * 60_000;
export const JWKS_COOLDOWN_MS = 60_000;
export const JWKS_TIMEOUT_MS = 5_000;

const USER_REF = /^((lms_coaching|lms_school):[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|erp:[A-Za-z0-9_-]{1,64})$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const GRANT_ENTRY = /^[a-z*][a-z0-9_.*]*:(own|team|branch|all)$/;

/** Only the shape: values are checked by authorize(). Anything unexpected is a rejection, never a guess. */
function claimsOf(payload: JWTPayload): PlatformClaims {
  const bad = (what: string): never => {
    throw new PlatformTokenError(what);
  };
  if (payload.ver !== TOKEN_VERSION) bad(`unknown ver ${JSON.stringify(payload.ver)}`);
  if (typeof payload.sub !== 'string' || !USER_REF.test(payload.sub)) bad('sub is not a user reference');
  if (typeof payload.tid !== 'string' || !UUID.test(payload.tid)) bad('tid is not a tenant id');
  if (payload.edition !== 'SCHOOL' && payload.edition !== 'COACHING') bad('edition is not SCHOOL or COACHING');
  if (!Array.isArray(payload.mods) || !payload.mods.every((m) => typeof m === 'string')) bad('mods is not a list of module keys');
  if (!Array.isArray(payload.grants)) bad('grants is not a list');
  for (const g of payload.grants as unknown[]) {
    const grant = g as Partial<Grant> | null;
    const okB = Array.isArray(grant?.b) && grant.b.length > 0 && grant.b.every((b) => typeof b === 'string' && b.length > 0);
    const okP = Array.isArray(grant?.p) && grant.p.every((e) => typeof e === 'string' && GRANT_ENTRY.test(e));
    if (!okB || !okP) bad('a grant is malformed');
  }
  if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') bad('iat and exp are required');
  return payload as unknown as PlatformClaims;
}

/**
 * Verifies RS256 platform tokens against the platform's published keys (JWKS).
 *
 * It accepts ONLY: RS256, a key found by its kid, `iss` equal to the configured issuer, `aud` equal to "erp", `exp`/`iat`
 * with 60 s of skew, `ver` 1. A token signed with a shared secret (HS256) or with no signature (`alg: none`) is refused
 * before any key is looked at, so no shared key can ever stand in for a platform key. A kid the cache does not know makes
 * the key set refetch (jose allows that once a minute), then it is refused.
 *
 * A token that is wrong is a PlatformTokenError (401). Keys that cannot be fetched at all are PlatformKeysUnavailableError
 * (503): the caller's token may be perfectly good, and it should keep it.
 */
export class PlatformTokenVerifier {
  constructor(
    private readonly issuer: string,
    private readonly keys: JWTVerifyGetKey,
  ) {}

  static fromConfig(config: { jwksUrl: string; issuer: string }): PlatformTokenVerifier {
    return new PlatformTokenVerifier(
      config.issuer,
      // E4 (owner, 20 Nov 2026): like createRemoteJWKSet, but the last good key set is kept for up to 24 h when a refresh fails
      resilientKeySet(new URL(config.jwksUrl), { cacheMs: JWKS_CACHE_MS, cooldownMs: JWKS_COOLDOWN_MS, timeoutMs: JWKS_TIMEOUT_MS }),
    );
  }

  async verify(token: string): Promise<PlatformClaims> {
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) throw new PlatformTokenError('token missing or too large');
    let alg: string | undefined;
    let kid: string | undefined;
    try {
      const header = decodeProtectedHeader(token);
      alg = header.alg;
      kid = header.kid;
    } catch {
      throw new PlatformTokenError('not a JWT');
    }
    if (alg !== 'RS256') throw new PlatformTokenError(`algorithm ${alg ?? '(none)'} is not RS256`);
    if (!kid) throw new PlatformTokenError('no kid in the header');
    // Super Admin keys (ids start with "sa-") are published in the same key list. A user token is never signed by one, so a token
    // that names one is refused before any key is looked at: a Super Admin key can never stand in for a user key.
    if (kid.startsWith('sa-')) throw new PlatformTokenError('a Super Admin key is not a user key');

    try {
      const { payload } = await jwtVerify(token, this.keys, {
        issuer: this.issuer,
        audience: PLATFORM_AUDIENCE,
        algorithms: ['RS256'],
        clockTolerance: CLOCK_SKEW_SECONDS,
      });
      return claimsOf(payload);
    } catch (e) {
      if (e instanceof PlatformTokenError) throw e;
      if (e instanceof errors.JWTExpired) throw new PlatformTokenError('expired');
      if (e instanceof errors.JWTClaimValidationFailed) throw new PlatformTokenError(`claim ${e.claim} is not acceptable`);
      if (e instanceof errors.JWKSNoMatchingKey) throw new PlatformTokenError('unknown kid');
      if (e instanceof errors.JWKSMultipleMatchingKeys) throw new PlatformTokenError('ambiguous kid');
      if (e instanceof errors.JWSSignatureVerificationFailed) throw new PlatformTokenError('bad signature');
      if (e instanceof errors.JWKSTimeout || e instanceof errors.JWKSInvalid) throw new PlatformKeysUnavailableError(e);
      // jose reports a failed JWKS download (a non-200 answer) as a generic error: that is the platform being unreachable, not a bad token.
      if (e instanceof errors.JOSEError && e.code === 'ERR_JOSE_GENERIC') throw new PlatformKeysUnavailableError(e);
      if (e instanceof errors.JOSEError) throw new PlatformTokenError(e.code);
      throw new PlatformKeysUnavailableError(e); // a network failure while fetching the keys
    }
  }
}
