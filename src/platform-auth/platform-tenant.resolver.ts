import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export type BranchStatus = 'ACTIVE' | 'CLOSED';
export type TenantStatus = 'ACTIVE' | 'TRIAL' | 'SUSPENDED';

export interface ResolvedBranch {
  /** The ERP's own branch id: what the data tables' branch_id column holds. */
  id: string;
  code: string;
  /** As of when the tenant was cached. Writes read it fresh from the database (see BranchWriteGate). */
  status: BranchStatus;
}

export interface ResolvedTenant {
  /** erp_tenants.id */
  id: string;
  /** The ERP's institute id: what every data table is scoped by. Comes from the registry, never from the token. */
  instituteId: string;
  status: TenantStatus;
  /** platform branch id -> ERP branch, for the branches that have been registered with a platform id. */
  branches: ReadonlyMap<string, ResolvedBranch>;
}

/** The registry could not be read. Never cached; the guard answers 503 rather than guess. */
export class PlatformTenantUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`platform tenant lookup unavailable: ${(cause as Error)?.message ?? cause}`);
  }
}

export const RESOLVER_CACHE_TTL_MS = 60_000;
export const RESOLVER_CACHE_MAX = 5_000;

interface Entry {
  tenant: ResolvedTenant | null;
  expiresAt: number;
}

/**
 * Maps the token's `tid` (a platform tenant id) to the ERP's tenant, and the platform's branch ids to the ERP's branches.
 *
 * One lookup returns the tenant and its branches, cached 60 s per platform tenant id, and a tenant that is not registered
 * is cached too (a flood of tokens for an unknown tenant costs one query a minute). Concurrent lookups share one query and
 * a database failure is thrown and not remembered. This is the same freshness the WP3a tenant check has: a suspension or a
 * new branch reaches every process within 60 seconds.
 *
 * It does not decide anything; the guard decides from what it returns.
 */
@Injectable()
export class PlatformTenantResolver {
  private readonly cache = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<ResolvedTenant | null>>();
  /** Replaceable in tests. */
  now: () => number = () => Date.now();

  constructor(private readonly prisma: PrismaService) {}

  async resolve(platformTenantId: string): Promise<ResolvedTenant | null> {
    const hit = this.cache.get(platformTenantId);
    if (hit && hit.expiresAt > this.now()) return hit.tenant;
    if (hit) this.cache.delete(platformTenantId);

    const pending = this.inflight.get(platformTenantId);
    if (pending) return pending;

    const lookup = this.load(platformTenantId).finally(() => this.inflight.delete(platformTenantId));
    this.inflight.set(platformTenantId, lookup);
    return lookup;
  }

  private async load(platformTenantId: string): Promise<ResolvedTenant | null> {
    let tenant: ResolvedTenant | null;
    try {
      const row = await this.prisma.erpTenant.findUnique({
        where: { platform_tenant_id: platformTenantId },
        select: {
          id: true,
          institute_id: true,
          status: true,
          branches: { select: { id: true, code: true, status: true, platform_branch_id: true } },
        },
      });
      if (!row) {
        tenant = null;
      } else {
        const branches = new Map<string, ResolvedBranch>();
        for (const b of row.branches) {
          if (b.platform_branch_id) branches.set(b.platform_branch_id, { id: b.id, code: b.code, status: b.status });
        }
        tenant = { id: row.id, instituteId: row.institute_id, status: row.status, branches };
      }
    } catch (e) {
      throw new PlatformTenantUnavailableError(e);
    }
    if (this.cache.size >= RESOLVER_CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(platformTenantId, { tenant, expiresAt: this.now() + RESOLVER_CACHE_TTL_MS });
    return tenant;
  }

  invalidate(platformTenantId: string): void {
    this.cache.delete(platformTenantId);
  }

  clear(): void {
    this.cache.clear();
  }
}
