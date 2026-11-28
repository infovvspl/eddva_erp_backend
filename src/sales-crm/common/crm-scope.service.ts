import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmActor } from './crm-actor';

/**
 * Which CRM branches a caller may touch.
 *
 * The CRM keeps its own list of branches (crm_branches). Under a platform sign-in each CRM branch MIRRORS one ERP branch
 * (`erp_branch_id`, made on first use), and the caller's platform grants decide which CRM branches they reach. A salesperson is bound to
 * one CRM branch (crm_salespeople.branch_id); the CRM already shows people their own data and their team's by USER ID, so a caller's
 * reach becomes "the people of my branches" (see CrmCoreService.visibility), plus the records that carry a branch of their own and have
 * no owner yet (an unassigned lead). A record outside the reach is NOT FOUND (404), never "forbidden".
 *
 *   module login, salesperson with no branch    the whole institute, exactly as before
 *   module login, salesperson bound to a branch the people and records of that branch
 *   a grant of `all` on every branch            the whole institute (and the only reach to a CRM branch with no ERP branch)
 *   `branch` on every branch                    every CRM branch that mirrors an ERP branch
 *   `branch` on listed branches                 the mirrors of those branches
 */
export interface CrmReach {
  /** Whole institute: no filter at all. */
  unrestricted: boolean;
  /** CRM branch ids the caller reaches (empty when unrestricted). */
  ids: number[];
}

const UNRESTRICTED: CrmReach = { unrestricted: true, ids: [] };

@Injectable()
export class CrmScopeService {
  private readonly cache = new WeakMap<CrmActor, Map<string, Promise<CrmReach>>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: BranchWriteGate,
  ) {}

  /** The CRM branches a PLATFORM caller reaches for a permission key (the route's own key by default). A module login: unrestricted here. */
  async reachOf(actor: CrmActor | undefined, key?: string): Promise<CrmReach> {
    if (!actor?.platform || !actor.reach) return UNRESTRICTED;
    let perKey = this.cache.get(actor);
    if (!perKey) this.cache.set(actor, (perKey = new Map()));
    const cacheKey = key ?? '';
    let pending = perKey.get(cacheKey);
    if (!pending) {
      pending = this.compute(actor, key);
      perKey.set(cacheKey, pending);
    }
    return pending;
  }

  private async compute(actor: CrmActor, key?: string): Promise<CrmReach> {
    const reach = actor.reach!(key);
    if (reach.everything) return UNRESTRICTED;
    await this.ensureMirrors(actor, reach.anyWithBranch ? undefined : reach.branchIds);
    const rows = await this.prisma.crmBranch.findMany({
      where: { institute_id: actor.institute_id, erp_branch_id: reach.anyWithBranch ? { not: null } : { in: reach.branchIds } },
      select: { branch_id: true },
    });
    return { unrestricted: false, ids: rows.map((r) => r.branch_id) };
  }

  /** Makes sure every ERP branch the caller reaches has its CRM branch (created on first use; idempotent). `only` limits it to those ERP branch ids. */
  async ensureMirrors(actor: CrmActor, only?: readonly string[]): Promise<void> {
    if (!actor.platform || !actor.erpTenantId) return;
    const branches = await this.prisma.erpBranch.findMany({
      where: { tenant_id: actor.erpTenantId, ...(only ? { id: { in: [...only] } } : {}) },
      select: { id: true, name: true, code: true },
    });
    if (branches.length === 0) return;
    const have = await this.prisma.crmBranch.findMany({
      where: { institute_id: actor.institute_id, erp_branch_id: { in: branches.map((b) => b.id) } },
      select: { erp_branch_id: true },
    });
    const mirrored = new Set(have.map((h) => h.erp_branch_id));
    for (const b of branches) if (!mirrored.has(b.id)) await this.createMirror(actor.institute_id, b);
  }

  private async createMirror(instituteId: string, branch: { id: string; name: string; code: string }): Promise<void> {
    // name and code are each unique per institute and may be taken by a branch made on the module login: add a suffix
    for (let attempt = 0; attempt < 5; attempt++) {
      const suffix = attempt === 0 ? '' : ` (${attempt + 1})`;
      try {
        await this.prisma.crmBranch.create({
          data: { institute_id: instituteId, name: `${branch.name}${suffix}`, code: attempt === 0 ? branch.code : `${branch.code}-${attempt + 1}`, erp_branch_id: branch.id },
        });
        return;
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') throw e;
        const done = await this.prisma.crmBranch.findFirst({ where: { institute_id: instituteId, erp_branch_id: branch.id }, select: { branch_id: true } });
        if (done) return;
      }
    }
    throw new UnprocessableEntityException({ message: 'Could not set up the Sales CRM for this branch.', error: 'BRANCH_SETUP_FAILED' });
  }

  /** The user ids of the salespeople bound to these CRM branches. */
  async userIdsIn(instituteId: string, branchIds: readonly number[]): Promise<string[]> {
    if (branchIds.length === 0) return [];
    const rows = await this.prisma.crmSalesperson.findMany({
      where: { institute_id: instituteId, branch_id: { in: [...branchIds] } },
      select: { eddva_user_id: true },
    });
    return rows.map((r) => r.eddva_user_id);
  }

  /** 404 unless the caller reaches this CRM branch. */
  assertReaches(r: CrmReach, branchId: number | null | undefined, what = 'Branch'): void {
    if (r.unrestricted) return;
    if (branchId == null || !r.ids.includes(branchId)) throw new NotFoundException(`${what} not found`);
  }

  /** A write into a branch whose ERP branch is closed is refused (422 BRANCH_CLOSED). A module login is never refused here. */
  async assertWritable(actor: CrmActor | undefined, branchId: number | null | undefined): Promise<void> {
    if (!actor?.platform || branchId == null) return;
    const row = await this.prisma.crmBranch.findFirst({ where: { branch_id: branchId, institute_id: actor.institute_id }, select: { erp_branch_id: true } });
    if (row?.erp_branch_id) await this.gate.assertWritable(row.erp_branch_id);
  }

  /**
   * The branch for a record a PLATFORM caller creates: the one named (it must be within reach), else the only branch they have, else none
   * for a whole-institute grant, else 422 BRANCH_REQUIRED. A module login is not handled here (its branch follows its salesperson profile).
   */
  async branchForCreate(actor: CrmActor, named?: number | null, key?: string): Promise<number | null> {
    const r = await this.reachOf(actor, key);
    if (named != null) {
      this.assertReaches(r, named);
      await this.assertWritable(actor, named);
      return named;
    }
    if (r.unrestricted) return null;
    if (r.ids.length === 1) {
      await this.assertWritable(actor, r.ids[0]);
      return r.ids[0];
    }
    throw new UnprocessableEntityException({ message: 'Say which branch this is for (branch_id): your role covers more than one branch.', error: 'BRANCH_REQUIRED' });
  }
}
