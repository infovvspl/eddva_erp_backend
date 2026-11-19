import { createHash, randomBytes, timingSafeEqual } from 'crypto';

/**
 * GPS ingest keys. Format: `gpsd_<device_id>_<43 chars base64url>` (32 random bytes). The device id inside the key tells the
 * server which device is speaking without a second header; the random part is the secret. Only SHA-256 of the whole key is
 * stored: the key is high-entropy random, so a slow password hash adds nothing, and a fast hash keeps every ping cheap.
 */
const KEY_RE = /^gpsd_([1-9][0-9]{0,9})_([A-Za-z0-9_-]{43})$/;

export function newDeviceKey(deviceId: number): string {
  return `gpsd_${deviceId}_${randomBytes(32).toString('base64url')}`;
}

export function hashDeviceKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/** The device id inside a well-formed key, or null for anything else (never throws on input from the network). */
export function deviceIdOfKey(key: string | undefined | null): number | null {
  if (typeof key !== 'string') return null;
  const m = KEY_RE.exec(key.trim());
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) ? id : null;
}

/** Constant-time comparison of a presented key with the stored hash. */
export function keyMatchesHash(
  key: string,
  storedHash: string | null | undefined,
): boolean {
  if (!storedHash || !/^[0-9a-f]{64}$/.test(storedHash)) return false;
  const a = Buffer.from(hashDeviceKey(key.trim()), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The key from `X-Device-Key: <key>` or `Authorization: Device <key>`. Query strings are deliberately not read (they end up in access logs). */
export function presentedKey(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  const first = (v: string | string[] | undefined) =>
    Array.isArray(v) ? v[0] : v;
  const direct = first(headers['x-device-key']);
  if (direct && direct.trim()) return direct.trim();
  const auth = first(headers['authorization']);
  const m = auth ? /^Device\s+(\S+)\s*$/i.exec(auth) : null;
  return m ? m[1] : undefined;
}
