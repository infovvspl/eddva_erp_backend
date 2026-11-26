import { Logger } from '@nestjs/common';
import { JSONWebKeySet, JWTVerifyGetKey, createLocalJWKSet, errors } from 'jose';

/** Keep using the last key set that was fetched successfully for at most this long when the platform cannot be reached (E4). */
export const LAST_GOOD_KEYS_MAX_AGE_MS = 24 * 60 * 60_000;

export interface ResilientKeySetOptions {
  /** A fetched key set is reused for this long before it is fetched again (as before: 10 minutes). */
  cacheMs: number;
  /** After a fetch attempt (success or failure), the next one waits at least this long (as before: 1 minute). */
  cooldownMs: number;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  logger?: Pick<Logger, 'error' | 'warn' | 'log'>;
}

/**
 * The platform's public keys, fetched from its JWKS URL, with ONE difference from jose's createRemoteJWKSet (owner's decision E4,
 * 20 Nov 2026): when a refresh FAILS, the last key set that was fetched successfully keeps being used for up to 24 hours, and every
 * failure is logged as an ERROR. Tokens still expire after 15 minutes, so this only keeps valid, unexpired tokens working through a
 * platform outage. With no usable key set at all, the error is jose's JWKSTimeout / a fetch error (the verifier answers 503).
 *
 * An unknown kid (a key rotation) triggers a refetch, at most once per cooldown, as before.
 */
export function resilientKeySet(url: URL, options: ResilientKeySetOptions): JWTVerifyGetKey {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const logger = options.logger ?? new Logger('PlatformKeys');
  let current: { keys: JWTVerifyGetKey; fetchedAt: number } | null = null;
  let lastAttempt = Number.NEGATIVE_INFINITY;
  let inflight: Promise<void> | null = null;

  const usable = () => current !== null && now() - current.fetchedAt < LAST_GOOD_KEYS_MAX_AGE_MS;

  async function refresh(): Promise<void> {
    lastAttempt = now();
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(options.timeoutMs) });
      if (!res.ok) throw new Error(`the platform answered ${res.status} for its keys`);
      const body = (await res.json()) as JSONWebKeySet;
      if (!body || !Array.isArray(body.keys)) throw new errors.JWKSInvalid('the platform key set is not a JWKS');
      current = { keys: createLocalJWKSet(body), fetchedAt: now() };
    } catch (e) {
      if (usable()) {
        const ageMin = Math.round((now() - current!.fetchedAt) / 60_000);
        logger.error(
          `PLATFORM KEYS COULD NOT BE REFRESHED (${(e as Error).message}); still using the last good key set, fetched ${ageMin} min ago ` +
            `(kept for at most 24 h). Platform logins keep working only until then.`,
        );
        return;
      }
      if (current) logger.error(`PLATFORM KEYS UNAVAILABLE: the last good key set is older than 24 h and was dropped (${(e as Error).message}).`);
      current = null;
      throw e;
    }
  }

  async function ensure(force: boolean): Promise<void> {
    const stale = current === null || now() - current.fetchedAt >= options.cacheMs;
    if (!force && !stale) return;
    if (now() - lastAttempt < options.cooldownMs && current !== null) return; // cooling down: keep what we have
    if (!inflight) inflight = refresh().finally(() => (inflight = null));
    await inflight;
  }

  return async (header, token) => {
    await ensure(false);
    if (!usable()) throw new errors.JWKSTimeout('no platform key set is available');
    try {
      return await current!.keys(header, token);
    } catch (e) {
      if (e instanceof errors.JWKSNoMatchingKey) {
        await ensure(true); // a rotation: fetch once more (respects the cooldown)
        if (!usable()) throw new errors.JWKSTimeout('no platform key set is available');
        return current!.keys(header, token);
      }
      throw e;
    }
  };
}
