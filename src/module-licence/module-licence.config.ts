/**
 * Settings of the module licence check (WP3c).
 *
 *   ERP_MODULE_LICENCE   off (default) | log | enforce
 *   LMS_BASE_URL         where the LMS answers GET /internal/erp/modules (already used by the ERP navigation)
 *   INTERNAL_API_KEY     the key the LMS expects in x-internal-key (already used by the ERP navigation)
 *
 *   off      nothing is checked and nothing is fetched: the ERP behaves exactly as before.
 *   log      every request is checked and the answer is only counted and reported, never enforced. This is how a deployment
 *            proves that no institute would be refused before it switches to enforce.
 *   enforce  an institute without the module is refused (403 MODULE_NOT_LICENSED); if the list of modules cannot be had at all
 *            the answer is 503 MODULE_CHECK_UNAVAILABLE. It never allows by guessing.
 *
 * A typo in the mode stops the application at start-up (it would otherwise silently mean "off"). `enforce` also refuses to start
 * without the LMS configured: with no list to check against it could only refuse everything.
 */
export type ModuleLicenceMode = 'off' | 'log' | 'enforce';

export interface ModuleLicenceConfig {
  mode: ModuleLicenceMode;
  /** The LMS the module list is read from; null when not configured (always null while the mode is off). */
  lms: { baseUrl: string; key: string } | null;
  /** Things worth one log line at start-up. */
  warnings: string[];
}

export const MODULE_LICENCE_CONFIG = Symbol('MODULE_LICENCE_CONFIG');

export class ModuleLicenceConfigError extends Error {
  constructor(message: string) {
    super(`Invalid module licence configuration: ${message}`);
  }
}

const MODES: readonly string[] = ['off', 'log', 'enforce'];

export function loadModuleLicenceConfig(env: NodeJS.ProcessEnv = process.env): ModuleLicenceConfig {
  const raw = (env.ERP_MODULE_LICENCE ?? '').trim().toLowerCase() || 'off';
  if (!MODES.includes(raw)) {
    throw new ModuleLicenceConfigError(`ERP_MODULE_LICENCE must be off, log or enforce (got "${env.ERP_MODULE_LICENCE}")`);
  }
  const mode = raw as ModuleLicenceMode;
  if (mode === 'off') return { mode, lms: null, warnings: [] };

  const baseUrl = (env.LMS_BASE_URL ?? '').trim().replace(/\/+$/, '');
  const key = (env.INTERNAL_API_KEY ?? '').trim();
  const warnings: string[] = [];
  if (!baseUrl || !key) {
    const missing = [!baseUrl && 'LMS_BASE_URL', !key && 'INTERNAL_API_KEY'].filter(Boolean).join(' and ');
    if (mode === 'enforce') throw new ModuleLicenceConfigError(`ERP_MODULE_LICENCE=enforce needs ${missing} (there is no module list to check against)`);
    warnings.push(`ERP_MODULE_LICENCE=log but ${missing} not set: requests with an old-style login cannot be checked, only platform tokens are`);
    return { mode, lms: null, warnings };
  }
  try {
    new URL(baseUrl);
  } catch {
    throw new ModuleLicenceConfigError('LMS_BASE_URL is not a valid URL');
  }
  return { mode, lms: { baseUrl, key }, warnings };
}
