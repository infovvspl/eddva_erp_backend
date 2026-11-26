import { readPeerHttpAllowedHosts } from '../peer-http';

/**
 * Settings of the Super Admin endpoints (Single Super Admin, Phase A).
 *
 *   ERP_SUPER_ADMIN_TOKEN   false (default) | true
 *   PLATFORM_JWKS_URL       where the platform publishes its public keys (required when on; the same setting platform tokens use)
 *   PLATFORM_ISSUER         the exact `iss` of the platform's tokens (required when on)
 *
 * OFF (the default): the Super Admin endpoints do not exist (404) and nothing is fetched. Platform tokens for users
 * (PLATFORM_TOKEN_ENABLED) are a separate switch and are not affected.
 * ON: both settings are required, the JWKS address must be https (or http for a host in PEER_HTTP_ALLOWED_HOSTS), and a
 * wrong value stops the application at start-up.
 */
export interface SuperAdminConfig {
  enabled: boolean;
  jwksUrl: string | null;
  issuer: string | null;
  warnings: string[];
}

export const SUPER_ADMIN_CONFIG = Symbol('SUPER_ADMIN_CONFIG');

export class SuperAdminConfigError extends Error {
  constructor(message: string) {
    super(`Invalid Super Admin configuration: ${message}`);
  }
}

const text = (v: string | undefined): string | null => {
  const t = (v ?? '').trim();
  return t === '' ? null : t;
};

export function loadSuperAdminConfig(env: NodeJS.ProcessEnv = process.env): SuperAdminConfig {
  const flag = text(env.ERP_SUPER_ADMIN_TOKEN)?.toLowerCase() ?? 'false';
  if (flag !== 'true' && flag !== 'false') throw new SuperAdminConfigError(`ERP_SUPER_ADMIN_TOKEN must be true or false (got "${env.ERP_SUPER_ADMIN_TOKEN}")`);
  if (flag === 'false') return { enabled: false, jwksUrl: null, issuer: null, warnings: [] };

  const jwks = text(env.PLATFORM_JWKS_URL);
  const issuer = text(env.PLATFORM_ISSUER);
  const missing = [!jwks && 'PLATFORM_JWKS_URL', !issuer && 'PLATFORM_ISSUER'].filter(Boolean);
  if (missing.length > 0) throw new SuperAdminConfigError(`ERP_SUPER_ADMIN_TOKEN=true needs ${missing.join(' and ')}`);
  let url: URL;
  try {
    url = new URL(jwks!);
  } catch {
    throw new SuperAdminConfigError('PLATFORM_JWKS_URL is not a valid URL');
  }
  const allowedHttp = readPeerHttpAllowedHosts(env);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowedHttp.includes(url.hostname.toLowerCase()))) {
    throw new SuperAdminConfigError('PLATFORM_JWKS_URL must be https (http is accepted only for a host listed in PEER_HTTP_ALLOWED_HOSTS; by default only a local address)');
  }
  const warnings: string[] = [];
  if (url.protocol === 'http:' && env.NODE_ENV === 'production') warnings.push(`PLATFORM_JWKS_URL uses plain http to ${url.hostname} (allowed by PEER_HTTP_ALLOWED_HOSTS): keep it on a private network`);
  return { enabled: true, jwksUrl: url.toString(), issuer: issuer!, warnings };
}
