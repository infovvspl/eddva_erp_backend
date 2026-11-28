import { connectivityOf } from './biometric.service';

describe('connectivityOf', () => {
  const now = new Date('2026-11-23T10:00:00Z');
  const minsAgo = (m: number) => new Date(now.getTime() - m * 60000);

  it('is online while the last contact is within the threshold', () => {
    expect(connectivityOf({ is_active: true, last_seen_at: minsAgo(2) }, 15, now)).toEqual({ connectivity: 'online', minutes_since_seen: 2 });
    expect(connectivityOf({ is_active: true, last_seen_at: minsAgo(15) }, 15, now).connectivity).toBe('online');
  });

  it('is offline once silent for longer than the threshold', () => {
    expect(connectivityOf({ is_active: true, last_seen_at: minsAgo(16) }, 15, now)).toEqual({ connectivity: 'offline', minutes_since_seen: 16 });
    expect(connectivityOf({ is_active: true, last_seen_at: minsAgo(600) }, 15, now).connectivity).toBe('offline');
  });

  it('respects a custom threshold', () => {
    expect(connectivityOf({ is_active: true, last_seen_at: minsAgo(20) }, 30, now).connectivity).toBe('online');
    expect(connectivityOf({ is_active: true, last_seen_at: minsAgo(20) }, 10, now).connectivity).toBe('offline');
  });

  it('is "never" for a device that has not connected yet', () => {
    expect(connectivityOf({ is_active: true, last_seen_at: null }, 15, now)).toEqual({ connectivity: 'never', minutes_since_seen: null });
  });

  it('is "disabled" for a deactivated device, whether or not it ever connected', () => {
    expect(connectivityOf({ is_active: false, last_seen_at: minsAgo(1) }, 15, now).connectivity).toBe('disabled');
    expect(connectivityOf({ is_active: false, last_seen_at: null }, 15, now).connectivity).toBe('disabled');
  });
});
