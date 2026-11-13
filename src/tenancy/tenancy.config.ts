/**
 * Settings of the tenancy module (WP3a). All of them are OFF unless set, and a value that is set but not understood stops
 * the application at start-up instead of silently turning a safety check off.
 *
 *   ERP_TENANT_CHECK     off (default) | log | enforce
 *   ERP_PLATFORM_SYNC    false (default) | true       whether POST /internal/platform/tenants exists at all
 *   PLATFORM_SERVICE_KEY the secret that endpoint wants in the x-service-key header (at least 24 characters; required
 *                        when ERP_PLATFORM_SYNC=true)
 */
export type TenantCheckMode = 'off' | 'log' | 'enforce';

export interface TenancyConfig {
  tenantCheck: TenantCheckMode;
  platformSync: boolean;
  serviceKey: string | null;
}

export const TENANCY_CONFIG = Symbol('TENANCY_CONFIG');
export const MIN_SERVICE_KEY_LENGTH = 24;

export class TenancyConfigError extends Error {
  constructor(message: string) {
    super(`Invalid tenancy configuration: ${message}`);
  }
}

function text(value: string | undefined): string | null {
  const v = (value ?? '').trim();
  return v === '' ? null : v;
}

export function loadTenancyConfig(env: NodeJS.ProcessEnv = process.env): TenancyConfig {
  const rawMode = text(env.ERP_TENANT_CHECK)?.toLowerCase() ?? 'off';
  if (rawMode !== 'off' && rawMode !== 'log' && rawMode !== 'enforce') {
    throw new TenancyConfigError(`ERP_TENANT_CHECK must be off, log or enforce (got "${env.ERP_TENANT_CHECK}")`);
  }

  const rawSync = text(env.ERP_PLATFORM_SYNC)?.toLowerCase() ?? 'false';
  if (rawSync !== 'true' && rawSync !== 'false') {
    throw new TenancyConfigError(`ERP_PLATFORM_SYNC must be true or false (got "${env.ERP_PLATFORM_SYNC}")`);
  }
  const platformSync = rawSync === 'true';

  const serviceKey = text(env.PLATFORM_SERVICE_KEY);
  if (platformSync && (serviceKey === null || serviceKey.length < MIN_SERVICE_KEY_LENGTH)) {
    throw new TenancyConfigError(
      `ERP_PLATFORM_SYNC=true needs PLATFORM_SERVICE_KEY of at least ${MIN_SERVICE_KEY_LENGTH} characters`,
    );
  }

  return { tenantCheck: rawMode, platformSync, serviceKey };
}
