import { KeyObject, createPublicKey } from 'node:crypto';
import { SuperAdminAudience, SuperAdminClaims, SuperAdminTokenError, verifySuperAdminToken } from './super-admin-token';

/**
 * Fetching and checking Super Admin keys, for the services that verify Super Admin tokens (LMS, ERP).
 * Pure Node (no framework): the LMS and the ERP carry an IDENTICAL COPY of this file and of super-admin-token.ts.
 * Change all of them together, and the contract (token/platform-token-super-admin.md) first.
 *
 * Only keys the platform marked `eddva_kind: super_admin` and whose id starts with "sa-" are ever kept, so a user key
 * published in the same JWKS can never verify a Super Admin token.
 */
export const SA_JWKS_CACHE_MS = 10 * 60_000;
export const SA_JWKS_COOLDOWN_MS = 60_000;
export const SA_JWKS_TIMEOUT_MS = 5_000;

/** The platform's keys cannot be fetched and none are cached: the token cannot be judged (503, not 401). */
export class SuperAdminKeysUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`platform keys unavailable: ${(cause as Error)?.message ?? cause}`);
  }
}

export interface KeyStoreOptions {
  cacheMs?: number;
  cooldownMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface JwkLike {
  kty?: string;
  kid?: string;
  n?: string;
  e?: string;
  eddva_kind?: string;
}

export class SuperAdminKeyStore {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private lastAttempt = 0;
  private inflight: Promise<void> | null = null;
  private readonly cacheMs: number;
  private readonly cooldownMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(
    private readonly jwksUrl: string,
    opts: KeyStoreOptions = {},
  ) {
    this.cacheMs = opts.cacheMs ?? SA_JWKS_CACHE_MS;
    this.cooldownMs = opts.cooldownMs ?? SA_JWKS_COOLDOWN_MS;
    this.timeoutMs = opts.timeoutMs ?? SA_JWKS_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  publicKeyFor(kid: string): KeyObject | undefined {
    return this.keys.get(kid);
  }

  /**
   * Makes sure the key set is good enough to judge a token that names this kid: fetches when nothing is cached, when the cache
   * is older than 10 minutes, or when the kid is unknown (at most once a minute, so a stream of bad tokens cannot make us hammer
   * the platform). A failed refresh keeps the keys already held; with none held it is an SuperAdminKeysUnavailableError.
   */
  async ensure(kid: string): Promise<void> {
    const t = this.now();
    const known = this.keys.has(kid);
    const fresh = this.fetchedAt > 0 && t - this.fetchedAt < this.cacheMs;
    if (known && fresh) return;
    if (!known && fresh && t - this.lastAttempt < this.cooldownMs) return;
    if (this.keys.size > 0 && t - this.lastAttempt < this.cooldownMs) return;
    await this.refresh();
  }

  private refresh(): Promise<void> {
    this.inflight ??= this.doRefresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async doRefresh(): Promise<void> {
    this.lastAttempt = this.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      let body: { keys?: JwkLike[] };
      try {
        const res = await this.fetchImpl(this.jwksUrl, { signal: controller.signal, headers: { accept: 'application/json' } });
        if (!res.ok) throw new Error(`the platform answered ${res.status}`);
        body = (await res.json()) as { keys?: JwkLike[] };
      } finally {
        clearTimeout(timer);
      }
      const next = new Map<string, KeyObject>();
      for (const k of body.keys ?? []) {
        if (k.eddva_kind !== 'super_admin' || k.kty !== 'RSA' || typeof k.kid !== 'string' || !k.kid.startsWith('sa-')) continue;
        try {
          next.set(k.kid, createPublicKey({ key: { kty: 'RSA', n: k.n, e: k.e }, format: 'jwk' }));
        } catch {
          // a key we cannot read is skipped, never trusted
        }
      }
      this.keys = next;
      this.fetchedAt = this.now();
    } catch (e) {
      if (this.keys.size === 0) throw new SuperAdminKeysUnavailableError(e);
      // keep serving with the keys we hold; the next unknown kid or expiry tries again
    }
  }
}

/** The kid of a compact JWT, read without trusting anything; undefined unless it is a Super Admin key id. */
export function peekSuperAdminKid(token: string): string | undefined {
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) return undefined;
  const first = token.split('.')[0];
  if (!first || !/^[A-Za-z0-9_-]+$/.test(first)) return undefined;
  try {
    const header = JSON.parse(Buffer.from(first, 'base64url').toString('utf8')) as { kid?: unknown };
    return typeof header.kid === 'string' && header.kid.startsWith('sa-') ? header.kid : undefined;
  } catch {
    return undefined;
  }
}

/** Checks a Super Admin token for one audience against the keys of the store. */
export class SuperAdminVerifier {
  constructor(
    private readonly issuer: string,
    private readonly audience: SuperAdminAudience,
    private readonly store: SuperAdminKeyStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Throws SuperAdminTokenError (401) for a bad token, SuperAdminKeysUnavailableError (503) when the keys cannot be had. */
  async verify(token: string): Promise<SuperAdminClaims> {
    const kid = peekSuperAdminKid(token);
    // A token that does not even name a Super Admin key never makes us call the platform.
    if (kid) await this.store.ensure(kid);
    else throw new SuperAdminTokenError('not a Super Admin key id');
    return verifySuperAdminToken(token, { issuer: this.issuer, audience: this.audience, now: this.now(), publicKeyFor: (k) => this.store.publicKeyFor(k) });
  }
}
