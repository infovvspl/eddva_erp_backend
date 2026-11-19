import {
  deviceIdOfKey,
  hashDeviceKey,
  keyMatchesHash,
  newDeviceKey,
  presentedKey,
} from './device-secret';
import { ingestAuthMode, ingestRatePerMinute } from './ingest-auth.config';
import { clientAddress, IngestRateLimiter } from './ingest-rate-limiter';

describe('GPS ingest keys', () => {
  it('a new key carries its device id and 32 random bytes, and is different every time', () => {
    const k = newDeviceKey(42);
    expect(k).toMatch(/^gpsd_42_[A-Za-z0-9_-]{43}$/);
    expect(newDeviceKey(42)).not.toBe(k);
    expect(deviceIdOfKey(k)).toBe(42);
  });

  it('anything that is not a well-formed key has no device id', () => {
    for (const bad of [
      undefined,
      null,
      '',
      'gpsd_42',
      'gpsd_0_' + 'a'.repeat(43),
      'gpsd_x_' + 'a'.repeat(43),
      'gpsd_42_' + 'a'.repeat(42),
      'Bearer abc',
    ]) {
      expect(deviceIdOfKey(bad as string)).toBeNull();
    }
  });

  it('matches only its own hash', () => {
    const k = newDeviceKey(7);
    expect(keyMatchesHash(k, hashDeviceKey(k))).toBe(true);
    expect(keyMatchesHash(newDeviceKey(7), hashDeviceKey(k))).toBe(false);
    expect(keyMatchesHash(k, null)).toBe(false);
    expect(keyMatchesHash(k, 'not-a-hash')).toBe(false);
  });

  it('reads X-Device-Key or "Authorization: Device <key>", never anything else', () => {
    expect(presentedKey({ 'x-device-key': ' abc ' })).toBe('abc');
    expect(presentedKey({ authorization: 'Device abc' })).toBe('abc');
    expect(presentedKey({ authorization: 'Bearer abc' })).toBeUndefined();
    expect(presentedKey({})).toBeUndefined();
  });
});

describe('settings', () => {
  it('TRACKING_INGEST_AUTH: off, log, enforce; default and unknown values are log (never silently off)', () => {
    expect(ingestAuthMode('off')).toBe('off');
    expect(ingestAuthMode('ENFORCE')).toBe('enforce');
    expect(ingestAuthMode('log')).toBe('log');
    expect(ingestAuthMode(undefined)).toBe('log');
    expect(ingestAuthMode('of')).toBe('log');
  });

  it('TRACKING_INGEST_RATE_PER_MIN: default 60, 0 turns it off, nonsense falls back to 60', () => {
    expect(ingestRatePerMinute(undefined)).toBe(60);
    expect(ingestRatePerMinute('0')).toBe(0);
    expect(ingestRatePerMinute('120')).toBe(120);
    expect(ingestRatePerMinute('-1')).toBe(60);
    expect(ingestRatePerMinute('abc')).toBe(60);
  });
});

describe('rate limit', () => {
  it('allows the budget, then answers with the seconds left; a new minute starts afresh', () => {
    const l = new IngestRateLimiter();
    const t0 = 1_000_000;
    expect(l.hit('v1|a', 2, t0)).toBe(0);
    expect(l.hit('v1|a', 2, t0 + 1000)).toBe(0);
    expect(l.hit('v1|a', 2, t0 + 2000)).toBe(58);
    expect(l.hit('v1|b', 2, t0 + 2000)).toBe(0);
    expect(l.hit('v1|a', 2, t0 + 60_000)).toBe(0);
    expect(l.hit('v1|a', 0, t0)).toBe(0);
  });

  it('uses the proxy headers only from the local proxy, and never the client-written part of X-Forwarded-For', () => {
    // nginx: X-Real-IP = $remote_addr (overwritten), X-Forwarded-For = <whatever the client sent>, $remote_addr (appended)
    expect(
      clientAddress('127.0.0.1', '1.2.3.4, 203.0.113.5', '203.0.113.5'),
    ).toBe('203.0.113.5');
    expect(clientAddress('127.0.0.1', '1.2.3.4, 203.0.113.5')).toBe(
      '203.0.113.5',
    );
    expect(clientAddress('::ffff:127.0.0.1', undefined, '203.0.113.5')).toBe(
      '203.0.113.5',
    );
    expect(clientAddress('198.51.100.9', '1.2.3.4', '1.2.3.4')).toBe(
      '198.51.100.9',
    );
    expect(clientAddress('127.0.0.1', undefined)).toBe('127.0.0.1');
  });
});
