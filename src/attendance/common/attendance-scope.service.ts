import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';
import { PrismaService } from '../../prisma/prisma.service';
import type { AttActor } from './att-actor';

/**
 * Which attendance branches a caller may touch.
 *
 * The Attendance module keeps its own list of branches (attendance_branches) and everything physical hangs off it: a class, an
 * employee and a biometric device carry `branch_id`; a section, student, daily record, leave and correction follow their class or
 * employee. Under a platform sign-in each attendance branch MIRRORS one ERP branch (`erp_branch_id`), so the caller's platform grants
 * decide which attendance branches they reach, and the rest follows by relation. No other table gets a branch column.
 *
 *   module login (no platform token)      unrestricted: exactly the old behaviour, every attendance branch of the institute
 *   a grant of `all` on every branch      unrestricted, and the only reach to an attendance branch with no ERP branch (made on the module login)
 *   `branch` on every branch              every attendance branch that mirrors an ERP branch
 *   `branch` on listed branches           the mirrors of those branches
 *
 * An attendance branch outside the caller's reach is NOT FOUND for them (404), never "forbidden": they learn nothing about it.
 */
export interface AttReach {
  /** Whole institute: no filter at all. */
  unrestricted: boolean;
  /** Attendance branch ids the caller reaches (empty when unrestricted). */
  ids: number[];
}

const UNRESTRICTED: AttReach = { unrestricted: true, ids: [] };

@Injectable()
export class AttendanceScopeService {
  private readonly cache = new WeakMap<AttActor, Map<string, Promise<AttReach>>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: BranchWriteGate,
  ) {}

  /** The attendance branches this caller reaches for a permission key (the route's own key by default). */
  async reachOf(actor: AttActor | undefined, key?: string): Promise<AttReach> {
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

  private async compute(actor: AttActor, key?: string): Promise<AttReach> {
    const reach = actor.reach!(key);
    if (reach.everything) return UNRESTRICTED;
    await this.ensureMirrors(actor, reach.anyWithBranch ? undefined : reach.branchIds);
    const rows = await this.prisma.attendanceBranch.findMany({
      where: {
        institute_id: actor.institute_id,
        erp_branch_id: reach.anyWithBranch ? { not: null } : { in: reach.branchIds },
      },
      select: { branch_id: true },
    });
    return { unrestricted: false, ids: rows.map((r) => r.branch_id) };
  }

  /**
   * Makes sure every ERP branch the caller reaches has its attendance branch (created on first use; idempotent). A new attendance
   * branch is a new row in this module's own table: nothing existing is changed. `only` limits it to those ERP branch ids.
   */
  async ensureMirrors(actor: AttActor, only?: readonly string[]): Promise<void> {
    if (!actor.platform || !actor.erpTenantId) return;
    const branches = await this.prisma.erpBranch.findMany({
      where: { tenant_id: actor.erpTenantId, ...(only ? { id: { in: [...only] } } : {}) },
      select: { id: true, name: true, code: true },
    });
    if (branches.length === 0) return;
    const have = await this.prisma.attendanceBranch.findMany({
      where: { institute_id: actor.institute_id, erp_branch_id: { in: branches.map((b) => b.id) } },
      select: { erp_branch_id: true },
    });
    const mirrored = new Set(have.map((h) => h.erp_branch_id));
    for (const b of branches) {
      if (mirrored.has(b.id)) continue;
      await this.createMirror(actor.institute_id, b);
    }
  }

  private async createMirror(instituteId: string, branch: { id: string; name: string; code: string }): Promise<void> {
    // the attendance code is unique per institute and may already be taken by a branch made on the module login: add a suffix
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = attempt === 0 ? branch.code : `${branch.code}-${attempt + 1}`;
      try {
        await this.prisma.attendanceBranch.create({ data: { institute_id: instituteId, name: branch.name, code, erp_branch_id: branch.id } });
        return;
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') throw e;
        // either another request just made this mirror (done), or the code is taken (try the next one)
        const done = await this.prisma.attendanceBranch.findFirst({ where: { institute_id: instituteId, erp_branch_id: branch.id }, select: { branch_id: true } });
        if (done) return;
      }
    }
    throw new UnprocessableEntityException({ message: 'Could not set up attendance for this branch.', error: 'BRANCH_SETUP_FAILED' });
  }

  // ── where-fragments (empty for an unrestricted caller) ──────────────────────────────────────────────────────────────────────

  /** For a table with its own `branch_id` (attendance_branches' own key is branch_id too): class, employee, device. */
  branch(r: AttReach): Prisma.AttendanceClassWhereInput {
    return r.unrestricted ? {} : { branch_id: { in: r.ids } };
  }

  employee(r: AttReach): Prisma.AttendanceEmployeeWhereInput {
    return r.unrestricted ? {} : { branch_id: { in: r.ids } };
  }

  device(r: AttReach): Prisma.AttendanceBiometricDeviceWhereInput {
    return r.unrestricted ? {} : { branch_id: { in: r.ids } };
  }

  section(r: AttReach): Prisma.AttendanceSectionWhereInput {
    return r.unrestricted ? {} : { class: { branch_id: { in: r.ids } } };
  }

  student(r: AttReach): Prisma.AttendanceStudentWhereInput {
    return r.unrestricted ? {} : { section: { class: { branch_id: { in: r.ids } } } };
  }

  /** A leave or correction belongs to a student or an employee. */
  person(r: AttReach): { OR?: ({ student: Prisma.AttendanceStudentWhereInput } | { employee: Prisma.AttendanceEmployeeWhereInput })[] } {
    return r.unrestricted ? {} : { OR: [{ student: this.student(r) }, { employee: this.employee(r) }] };
  }

  /** The ids as a SQL array for hand-written reports. */
  sqlIds(r: AttReach): number[] | null {
    return r.unrestricted ? null : r.ids;
  }

  // ── rules for one branch ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** 404 unless the caller reaches this attendance branch. */
  assertReaches(r: AttReach, branchId: number | null | undefined, what = 'Branch'): void {
    if (r.unrestricted) return;
    if (branchId == null || !r.ids.includes(branchId)) throw new NotFoundException(`${what} not found`);
  }

  /** A write into a branch whose ERP branch is closed is refused (422 BRANCH_CLOSED). A module login is never refused here. */
  async assertWritable(actor: AttActor | undefined, branchId: number | null | undefined): Promise<void> {
    if (!actor?.platform || branchId == null) return;
    const row = await this.prisma.attendanceBranch.findFirst({ where: { branch_id: branchId, institute_id: actor.institute_id }, select: { erp_branch_id: true } });
    if (row?.erp_branch_id) await this.gate.assertWritable(row.erp_branch_id);
  }

  /** The branch for a new record: the one named, which must be within reach. */
  async branchForCreate(actor: AttActor | undefined, named: number, key?: string): Promise<number> {
    const r = await this.reachOf(actor, key);
    this.assertReaches(r, named);
    await this.assertWritable(actor, named);
    return named;
  }
}
