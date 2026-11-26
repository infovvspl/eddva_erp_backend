import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** How long one institute's synced list is reused in this process. A switch on the platform reaches requests within seconds. */
export const SYNCED_MODULES_TTL_MS = 2_000;
const MAX_ENTRIES = 5_000;

/**
 * The platform is the single master for modules (owner's decision, 20 Nov 2026). The platform sends each tenant's ENABLED erp.*
 * modules with every tenant delivery; the ERP stores them on erp_tenants (enabled_modules, modules_synced_at). This reads that
 * synced copy for the licence check and the platform-token permission check, on EVERY request:
 *
 *  - a Set (possibly empty = every ERP module off) for an institute the platform has synced modules for;
 *  - null for an institute that was never synced (not linked to the platform): the old rules apply.
 *
 * Read from the ERP's own database, so a platform outage changes nothing: the last synced copy keeps applying.
 */
@Injectable()
export class SyncedModulesService {
  private readonly cache = new Map<string, { at: number; modules: ReadonlySet<string> | null }>();
  now: () => number = () => Date.now();

  constructor(private readonly prisma: PrismaService) {}

  async forInstitute(instituteId: string): Promise<ReadonlySet<string> | null> {
    const hit = this.cache.get(instituteId);
    if (hit && this.now() - hit.at < SYNCED_MODULES_TTL_MS) return hit.modules;
    const row = await this.prisma.erpTenant.findUnique({
      where: { institute_id: instituteId },
      select: { enabled_modules: true, modules_synced_at: true },
    });
    const modules =
      row && row.modules_synced_at && Array.isArray(row.enabled_modules)
        ? new Set((row.enabled_modules as unknown[]).filter((m): m is string => typeof m === 'string'))
        : null;
    if (this.cache.size >= MAX_ENTRIES && !this.cache.has(instituteId)) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(instituteId, { at: this.now(), modules });
    return modules;
  }

  /** Called by the tenant sync after it stored a new list, so this process applies it at once. */
  invalidate(instituteId: string): void {
    this.cache.delete(instituteId);
  }
}
