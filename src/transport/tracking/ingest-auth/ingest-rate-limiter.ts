import { Injectable } from '@nestjs/common';

/**
 * Fixed one-minute window per key (vehicle + client address). In memory: right for the single ERP process we run (pm2, one
 * instance). With more than one instance each would count separately; move this to Redis before scaling out.
 */
@Injectable()
export class IngestRateLimiter {
  private readonly windows = new Map<
    string,
    { start: number; count: number }
  >();
  private lastSweep = 0;

  /** Counts one request. Returns 0 when allowed, otherwise the seconds until the window resets. */
  hit(key: string, limitPerMinute: number, now = Date.now()): number {
    if (limitPerMinute <= 0) return 0;
    this.sweep(now);
    const w = this.windows.get(key);
    if (!w || now - w.start >= 60_000) {
      this.windows.set(key, { start: now, count: 1 });
      return 0;
    }
    w.count += 1;
    return w.count > limitPerMinute
      ? Math.max(1, Math.ceil((w.start + 60_000 - now) / 1000))
      : 0;
  }

  reset(): void {
    this.windows.clear();
  }

  /** Drops finished windows once a minute, so the map cannot grow without bound. */
  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [k, w] of this.windows)
      if (now - w.start >= 60_000) this.windows.delete(k);
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

const one = (v: string | string[] | undefined) =>
  Array.isArray(v) ? v[v.length - 1] : v;

/**
 * The client's address. The ERP runs behind nginx on the same machine and Express is not set to trust proxies, so every
 * request arrives from 127.0.0.1. Only then are the proxy's headers used:
 *   1. X-Real-IP: nginx sets it to $remote_addr, overwriting anything the client sent (eddva-erp-dev.conf);
 *   2. otherwise the LAST X-Forwarded-For entry: nginx uses $proxy_add_x_forwarded_for, which APPENDS the real address to
 *      whatever the client sent, so the first entries are the client's own claims and must not be trusted.
 * A request that reaches the app directly cannot choose its address with either header.
 */
export function clientAddress(
  remote: string | undefined,
  forwardedFor: string | string[] | undefined,
  realIp?: string | string[],
): string {
  const r = remote ?? 'unknown';
  if (!LOOPBACK.has(r)) return r;
  const real = one(realIp)?.trim();
  if (real) return real;
  const parts = (one(forwardedFor) ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? parts[parts.length - 1] : r;
}
