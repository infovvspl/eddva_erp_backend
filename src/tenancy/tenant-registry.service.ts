import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * What the registry says about an institute.
 *  ok             registered and ACTIVE or TRIAL (the platform gives tokens to both)
 *  suspended      registered, but SUSPENDED
 *  not-registered no such institute in erp_tenants
 */
export type TenantVerdict = 'ok' | 'suspended' | 'not-registered';

/** The registry could not be read (database error). Never cached: the next request asks again. */
export class TenantRegistryUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`tenant registry unavailable: ${(cause as Error)?.message ?? cause}`);
  }
}

export const TENANT_CACHE_TTL_MS = 60_000;
export const TENANT_CACHE_MAX = 5_000;

interface Entry {
  verdict: TenantVerdict;
  expiresAt: number;
}

/**
 * Reads erp_tenants for the tenant check, with a 60-second memory cache (answers "registered" and "not registered"
 * alike, so a flood of requests for an unknown institute costs one query a minute). The cache is bounded, concurrent
 * lookups of one institute share one query, and a database failure is thrown, not remembered. A change made through
 * POST /internal/platform/tenants drops that institute from this process at once; other processes catch up within 60 s.
 */
@Injectable()
export class TenantRegistryService {
  private readonly cache = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<TenantVerdict>>();
  /** Replaceable in tests. */
  now: () => number = () => Date.now();

  constructor(private readonly prisma: PrismaService) {}

  async check(instituteId: string): Promise<TenantVerdict> {
    const hit = this.cache.get(instituteId);
    if (hit && hit.expiresAt > this.now()) return hit.verdict;
    if (hit) this.cache.delete(instituteId);

    const pending = this.inflight.get(instituteId);
    if (pending) return pending;

    const lookup = this.load(instituteId).finally(() => this.inflight.delete(instituteId));
    this.inflight.set(instituteId, lookup);
    return lookup;
  }

  private async load(instituteId: string): Promise<TenantVerdict> {
    let verdict: TenantVerdict;
    try {
      const row = await this.prisma.erpTenant.findUnique({ where: { institute_id: instituteId }, select: { status: true } });
      verdict = !row ? 'not-registered' : row.status === 'SUSPENDED' ? 'suspended' : 'ok';
    } catch (e) {
      throw new TenantRegistryUnavailableError(e);
    }
    if (this.cache.size >= TENANT_CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(instituteId, { verdict, expiresAt: this.now() + TENANT_CACHE_TTL_MS });
    return verdict;
  }

  /** Forget what this process knows about an institute (called after the registry was changed). */
  invalidate(instituteId: string): void {
    this.cache.delete(instituteId);
  }

  clear(): void {
    this.cache.clear();
  }
}
