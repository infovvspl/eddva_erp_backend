/**
 * TRACKING_INGEST_AUTH decides what POST /api/transport/tracking/ingest/:vehicleId requires:
 *   off      no key needed (the behaviour before this change)
 *   log      (default) a valid key is checked when sent; a ping without one is still accepted, and a warning is logged,
 *            so existing devices keep working while each one gets its key
 *   enforce  only a valid key for that vehicle's device is accepted; anything else is 401, before the vehicle is looked up
 * Read on every request, so a restart is enough to change it. An unknown value counts as `log` (never silently `off`).
 *
 * TRACKING_INGEST_RATE_PER_MIN: pings allowed per vehicle and client address per minute (default 60; 0 = no limit).
 */
export type IngestAuthMode = 'off' | 'log' | 'enforce';

export function ingestAuthMode(
  raw: string | undefined = process.env.TRACKING_INGEST_AUTH,
): IngestAuthMode {
  const v = (raw ?? '').trim().toLowerCase();
  return v === 'off' || v === 'enforce' ? v : 'log';
}

export function ingestRatePerMinute(
  raw: string | undefined = process.env.TRACKING_INGEST_RATE_PER_MIN,
): number {
  if (raw === undefined || raw.trim() === '') return 60;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 60;
}
