import { readPeerHttpAllowedHosts } from './peer-http';

/**
 * Settings of the platform-token guard (WP3b).
 *
 *   PLATFORM_TOKEN_ENABLED   false (default) | true
 *   PLATFORM_JWKS_URL        where the platform publishes its public keys (required when enabled)
 *   PLATFORM_ISSUER          the exact `iss` of the platform's tokens (required when enabled)
 *
 * OFF (the default): the JWKS and issuer variables are IGNORED (with a warning if they are set), so a deployment that
 * has the flag off can never fail because of them, and nothing is fetched or verified.
 * ON: both are required, the JWKS address must be https (http only for a host in PEER_HTTP_ALLOWED_HOSTS; default loopback), and a missing or
 * malformed value stops the application at start-up.
 *
 * NOTE: the names PLATFORM_JWKS_URL and PLATFORM_ISSUER are the ones the abandoned feat/platform-token branch also uses.
 * That branch is superseded and will not be merged; if it ever were, setting these two names would switch ITS behaviour on too.
 */
export interface PlatformAuthConfig {
  enabled: boolean;
  jwksUrl: string | null;
  issuer: string | null;
  /** Settings found while loading that are worth a log line (set while the flag is off). */
  warnings: string[];
}

export const PLATFORM_AUTH_CONFIG = Symbol('PLATFORM_AUTH_CONFIG');

export class PlatformAuthConfigError extends Error {
  constructor(message: string) {
    super(`Invalid platform-token configuration: ${message}`);
  }
}

function text(value: string | undefined): string | null {
  const v = (value ?? '').trim();
  return v === '' ? null : v;
}

export function loadPlatformAuthConfig(env: NodeJS.ProcessEnv = process.env): PlatformAuthConfig {
  const rawFlag = text(env.PLATFORM_TOKEN_ENABLED)?.toLowerCase() ?? 'false';
  if (rawFlag !== 'true' && rawFlag !== 'false') {
    throw new PlatformAuthConfigError(`PLATFORM_TOKEN_ENABLED must be true or false (got "${env.PLATFORM_TOKEN_ENABLED}")`);
  }
  const jwks = text(env.PLATFORM_JWKS_URL);
  const issuer = text(env.PLATFORM_ISSUER);

  if (rawFlag === 'false') {
    const warnings: string[] = [];
    if (jwks || issuer) warnings.push('PLATFORM_JWKS_URL / PLATFORM_ISSUER are set but PLATFORM_TOKEN_ENABLED is not true: they are ignored');
    return { enabled: false, jwksUrl: null, issuer: null, warnings };
  }

  const missing = [!jwks && 'PLATFORM_JWKS_URL', !issuer && 'PLATFORM_ISSUER'].filter(Boolean);
  if (missing.length > 0) {
    throw new PlatformAuthConfigError(`PLATFORM_TOKEN_ENABLED=true needs ${missing.join(' and ')}`);
  }
  let url: URL;
  try {
    url = new URL(jwks!);
  } catch {
    throw new PlatformAuthConfigError('PLATFORM_JWKS_URL is not a valid URL');
  }
  const allowedHttp = readPeerHttpAllowedHosts(env);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowedHttp.includes(url.hostname.toLowerCase()))) {
    throw new PlatformAuthConfigError('PLATFORM_JWKS_URL must be https (http is accepted only for a host listed in PEER_HTTP_ALLOWED_HOSTS; by default only a local address)');
  }
  const warnings: string[] = [];
  if (url.protocol === 'http:' && env.NODE_ENV === 'production') warnings.push(`PLATFORM_JWKS_URL uses plain http to ${url.hostname} (allowed by PEER_HTTP_ALLOWED_HOSTS): keep it on a private network`);
  return { enabled: true, jwksUrl: url.toString(), issuer: issuer!, warnings };
}
