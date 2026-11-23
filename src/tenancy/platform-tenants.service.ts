import { ConflictException, Injectable } from '@nestjs/common';
import { ErpBranch, ErpTenant, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { prefixFormatsFor } from '../numbering/document-formats';
import { PlatformBranchDto, PlatformTenantDto } from './platform-tenants.dto';
import { TenantRegistryService } from './tenant-registry.service';

export interface UpsertBranchResult {
  id: string;
  platformBranchId: string | null;
  code: string;
  status: string;
  created: boolean;
  changed: boolean;
}

export interface UpsertTenantResult {
  tenant: { id: string; instituteId: string; platformTenantId: string | null; slug: string | null; status: string };
  created: boolean;
  /** B10: the document series that got the institute code as prefix (only for a tenant created by this call). */
  documentPrefixes?: string[];
  /** true when anything was created or changed; false when the call found everything as sent (idempotent). */
  changed: boolean;
  branches: UpsertBranchResult[];
}

/** What the ERP holds for one platform tenant (read-only; the platform's "In the ERP" panel). */
export interface TenantSyncView {
  instituteId: string;
  slug: string | null;
  name: string;
  edition: string;
  status: string;
  /** The ERP's synced copy of the platform's enabled erp.* modules (sorted). Null = never synced (every module allowed: old behaviour). */
  enabledModules: string[] | null;
  modulesSyncedAt: string | null;
  branches: { total: number; active: number };
}

const isUnique = (e: unknown): boolean => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/**
 * Creates or updates one ErpTenant and its ErpBranches from what eddva-platform says. Safe to repeat: the same body
 * changes nothing the second time. Rules:
 *  - a tenant is found by its platform id, else by its ERP institute id. An institute that exists WITHOUT a platform
 *    tenant (a backfilled school) is LINKED to it; one already linked to another platform tenant is a 409.
 *  - the institute id of a platform tenant never changes, and neither does a slug once set (409).
 *  - a branch is found by its platform id, else by its code among branches not yet linked (linked), never created twice.
 *  - branches are never deleted, a branch missing from the body is left alone, a branch sent without a status keeps the
 *    one it has, and a CLOSED branch never reopens: an explicit ACTIVE for it is a 409.
 * Everything happens in one transaction: a 409 leaves nothing half-done.
 */
@Injectable()
export class PlatformTenantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: TenantRegistryService,
  ) {}

  async upsert(dto: PlatformTenantDto): Promise<UpsertTenantResult> {
    let result: UpsertTenantResult;
    try {
      result = await this.prisma.$transaction((tx) => this.apply(tx, dto));
    } catch (e) {
      // Two calls racing to create the same row: the loser sees the unique index. Calling again finds the row.
      if (isUnique(e)) throw new ConflictException('A concurrent change or a duplicate id/code/slug conflicts with this request; retry.');
      throw e;
    }
    this.registry.invalidate(dto.instituteId);
    return result;
  }

  /** Read-only: what the ERP holds for this platform tenant, or null when the ERP does not have it. Changes nothing. */
  async syncView(platformTenantId: string): Promise<TenantSyncView | null> {
    const t = await this.prisma.erpTenant.findUnique({ where: { platform_tenant_id: platformTenantId } });
    if (!t) return null;
    const [total, active] = await Promise.all([
      this.prisma.erpBranch.count({ where: { tenant_id: t.id } }),
      this.prisma.erpBranch.count({ where: { tenant_id: t.id, status: 'ACTIVE' } }),
    ]);
    const mods = Array.isArray(t.enabled_modules) ? (t.enabled_modules as unknown[]).filter((m): m is string => typeof m === 'string').sort() : null;
    return {
      instituteId: t.institute_id,
      slug: t.slug,
      name: t.name,
      edition: t.edition,
      status: t.status,
      enabledModules: mods,
      modulesSyncedAt: t.modules_synced_at ? t.modules_synced_at.toISOString() : null,
      branches: { total, active },
    };
  }

  private async apply(tx: Prisma.TransactionClient, dto: PlatformTenantDto): Promise<UpsertTenantResult> {
    const byPlatform = await tx.erpTenant.findUnique({ where: { platform_tenant_id: dto.platformTenantId } });
    const byInstitute = await tx.erpTenant.findUnique({ where: { institute_id: dto.instituteId } });

    if (byPlatform && byPlatform.institute_id !== dto.instituteId) {
      throw new ConflictException(`Platform tenant ${dto.platformTenantId} is already registered as institute "${byPlatform.institute_id}".`);
    }
    if (byInstitute && byInstitute.platform_tenant_id && byInstitute.platform_tenant_id !== dto.platformTenantId) {
      throw new ConflictException(`Institute "${dto.instituteId}" is already linked to another platform tenant.`);
    }

    const existing: ErpTenant | null = byPlatform ?? byInstitute;
    let tenant: ErpTenant;
    let created = false;
    let changed = false;

    if (!existing) {
      tenant = await tx.erpTenant.create({
        data: {
          institute_id: dto.instituteId,
          platform_tenant_id: dto.platformTenantId,
          slug: dto.slug ?? null,
          name: dto.name,
          edition: dto.edition,
          status: dto.status,
          source: 'PLATFORM',
          ...(dto.modules !== undefined ? { enabled_modules: sortedModules(dto.modules), modules_synced_at: new Date() } : {}),
          ...(dto.code ? { code: dto.code } : {}),
          ...(dto.gstin ? { gstin: dto.gstin } : {}),
        },
      });
      created = true;
      changed = true;
    } else {
      if (existing.slug && dto.slug && existing.slug !== dto.slug) {
        throw new ConflictException('A tenant slug never changes once set.');
      }
      if (existing.code && dto.code && existing.code !== dto.code) {
        throw new ConflictException('An institute code never changes once set.');
      }
      const data: Prisma.ErpTenantUpdateInput = {};
      if (existing.platform_tenant_id !== dto.platformTenantId) data.platform_tenant_id = dto.platformTenantId; // link
      if (!existing.slug && dto.slug) data.slug = dto.slug;
      if (existing.name !== dto.name) data.name = dto.name;
      if (existing.edition !== dto.edition) data.edition = dto.edition;
      if (existing.status !== dto.status) data.status = dto.status;
      // B10: mirrored fields of a linked tenant (new columns only)
      if (!existing.code && dto.code) data.code = dto.code;
      if (dto.gstin !== undefined && existing.gstin !== dto.gstin) data.gstin = dto.gstin;
      // the synced module copy: only these two new columns, and only when the platform's list differs (A4-0a exception: mirrored
      // fields of a linked tenant, never a delete)
      if (dto.modules !== undefined) {
        const next = sortedModules(dto.modules);
        if (!existing.modules_synced_at || JSON.stringify(existing.enabled_modules) !== JSON.stringify(next)) {
          data.enabled_modules = next;
          data.modules_synced_at = new Date();
        }
      }
      if (Object.keys(data).length > 0) {
        tenant = await tx.erpTenant.update({ where: { id: existing.id }, data });
        changed = true;
      } else {
        tenant = existing;
      }
    }

    // B10: a NEW institute's documents start with its code (TC2/2026-27/00001). Only for a tenant this call created:
    // an existing institute's numbering is never changed here (data-safety rule); its admin sets a prefix in the ERP.
    // ON CONFLICT DO NOTHING: a format that already exists is kept.
    const documentPrefixes: string[] = [];
    if (created && tenant.code) {
      for (const f of prefixFormatsFor(tenant.code)) {
        const rows = await tx.$queryRaw<{ series: string }[]>`
          INSERT INTO institute_document_formats (institute_id, series, prefix, width, updated_at)
          VALUES (${tenant.institute_id}, ${f.series}, ${f.prefix}, ${f.width}, now())
          ON CONFLICT (institute_id, series) DO NOTHING
          RETURNING series`;
        if (rows.length) documentPrefixes.push(f.series);
      }
    }

    const branches: UpsertBranchResult[] = [];
    for (const b of dto.branches ?? []) {
      const r = await this.applyBranch(tx, tenant.id, b);
      if (r.changed) changed = true;
      branches.push(r);
    }

    return {
      tenant: {
        id: tenant.id,
        instituteId: tenant.institute_id,
        platformTenantId: tenant.platform_tenant_id,
        slug: tenant.slug,
        status: tenant.status,
      },
      created,
      changed,
      ...(documentPrefixes.length ? { documentPrefixes } : {}),
      branches,
    };
  }

  private async applyBranch(tx: Prisma.TransactionClient, tenantId: string, b: PlatformBranchDto): Promise<UpsertBranchResult> {
    // No status sent means "leave it as it is" (and ACTIVE for a branch that is new).
    const explicit = b.status;
    const byPlatform = await tx.erpBranch.findUnique({ where: { platform_branch_id: b.platformBranchId } });
    if (byPlatform && byPlatform.tenant_id !== tenantId) {
      throw new ConflictException(`Platform branch ${b.platformBranchId} belongs to another tenant.`);
    }
    const byCode = await tx.erpBranch.findUnique({ where: { tenant_id_code: { tenant_id: tenantId, code: b.code } } });

    let existing: ErpBranch | null = byPlatform;
    if (!existing && byCode) {
      if (byCode.platform_branch_id) throw new ConflictException(`Branch code "${b.code}" is already used by another platform branch.`);
      existing = byCode; // a branch the ERP knew by code only: link it
    }
    if (existing && byCode && byCode.id !== existing.id) {
      throw new ConflictException(`Branch code "${b.code}" is already used by another branch of this tenant.`);
    }

    if (!existing) {
      const row = await tx.erpBranch.create({
        data: {
          tenant_id: tenantId,
          platform_branch_id: b.platformBranchId,
          name: b.name,
          code: b.code,
          status: explicit ?? 'ACTIVE',
          closed_at: explicit === 'CLOSED' ? new Date() : null,
        },
      });
      return { id: row.id, platformBranchId: row.platform_branch_id, code: row.code, status: row.status, created: true, changed: true };
    }

    if (existing.status === 'CLOSED' && explicit === 'ACTIVE') {
      throw new ConflictException(`Branch "${existing.code}" is closed; a closed branch never reopens.`);
    }
    const data: Prisma.ErpBranchUpdateInput = {};
    if (existing.platform_branch_id !== b.platformBranchId) data.platform_branch_id = b.platformBranchId;
    if (existing.name !== b.name) data.name = b.name;
    if (existing.code !== b.code) data.code = b.code;
    if (existing.status === 'ACTIVE' && explicit === 'CLOSED') {
      data.status = 'CLOSED';
      data.closed_at = new Date();
    }
    if (Object.keys(data).length === 0) {
      return { id: existing.id, platformBranchId: existing.platform_branch_id, code: existing.code, status: existing.status, created: false, changed: false };
    }
    const row = await tx.erpBranch.update({ where: { id: existing.id }, data });
    return { id: row.id, platformBranchId: row.platform_branch_id, code: row.code, status: row.status, created: false, changed: true };
  }
}

/** One stable form for the synced list (sorted, no duplicates), so "unchanged" compares equal. */
function sortedModules(modules: string[]): string[] {
  return [...new Set(modules)].sort();
}
