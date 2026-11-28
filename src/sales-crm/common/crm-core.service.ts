import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { CrmAccessService, isCrmAdmin } from './crm-access.service';
import type { CrmActor } from './crm-actor';
import { CrmScopeService } from './crm-scope.service';
import { BusinessException } from './business-exception';
import { Db, isUniqueViolation } from './crm-common';

/**
 * Whose data a caller may see. `ids` are the user ids whose leads, tasks, sales, activities and field work are visible. `branchIds`, when
 * present, are CRM branches whose records that have a branch of their own but no owner yet (an unassigned lead, a customer nobody owns)
 * are visible too: it is set only for a caller kept to a branch (a platform Centre Head, or a salesperson bound to a branch).
 */
export type Visibility = { all: true } | { all: false; ids: string[]; branchIds?: number[] };

export const DEFAULT_STAGES: ReadonlyArray<{
  name: string;
  kind: 'open' | 'won' | 'lost';
  probability: number;
  color: string;
}> = [
  { name: 'New Lead', kind: 'open', probability: 10, color: '#64748b' },
  { name: 'Contacted', kind: 'open', probability: 20, color: '#0ea5e9' },
  { name: 'Interested', kind: 'open', probability: 35, color: '#6366f1' },
  { name: 'Qualified', kind: 'open', probability: 50, color: '#8b5cf6' },
  {
    name: 'Meeting Scheduled',
    kind: 'open',
    probability: 60,
    color: '#d97706',
  },
  { name: 'Proposal Sent', kind: 'open', probability: 70, color: '#ea580c' },
  { name: 'Negotiation', kind: 'open', probability: 85, color: '#dc2626' },
  {
    name: 'Converted / Closed Won',
    kind: 'won',
    probability: 100,
    color: '#16a34a',
  },
  { name: 'Lost', kind: 'lost', probability: 0, color: '#475569' },
];
const DEFAULT_SOURCES = [
  'Website',
  'Walk-in',
  'Referral',
  'Phone enquiry',
  'Social media',
  'Advertisement',
  'Event / Campaign',
  'Other',
];
const DEFAULT_CATEGORIES = [
  { name: 'Individual', color: '#0ea5e9' },
  { name: 'Business', color: '#6366f1' },
  { name: 'Institution', color: '#16a34a' },
  { name: 'Channel partner', color: '#d97706' },
];

/**
 * Cross-cutting lookups every CRM service needs: per-institute settings (seeded with the
 * default pipeline on first use), number sequences, who-can-see-whose-data, and name lookups.
 */
@Injectable()
export class CrmCoreService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: CrmAccessService,
    private readonly scope: CrmScopeService,
  ) {}

  /** The institute's settings row. The first call also seeds the default stages, sources and categories. */
  async settings(instituteId: string) {
    const found = await this.prisma.crmSetting.findUnique({
      where: { institute_id: instituteId },
    });
    if (found) return found;
    try {
      // Settings row and defaults commit together, so a concurrent first request that loses the
      // race (unique violation) always finds a fully seeded institute.
      return await this.prisma.$transaction(async (tx) => {
        const created = await tx.crmSetting.create({
          data: { institute_id: instituteId },
        });
        await this.seedDefaults(tx, instituteId);
        return created;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return this.prisma.crmSetting.findUniqueOrThrow({
          where: { institute_id: instituteId },
        });
      }
      throw err;
    }
  }

  private async seedDefaults(db: Db, instituteId: string) {
    await db.crmStage.createMany({
      data: DEFAULT_STAGES.map((s, i) => ({
        institute_id: instituteId,
        name: s.name,
        kind: s.kind,
        probability: s.probability,
        color: s.color,
        position: (i + 1) * 10,
        is_system: true,
      })),
      skipDuplicates: true,
    });
    await db.crmLeadSource.createMany({
      data: DEFAULT_SOURCES.map((name) => ({
        institute_id: instituteId,
        name,
      })),
      skipDuplicates: true,
    });
    await db.crmLeadCategory.createMany({
      data: DEFAULT_CATEGORIES.map((c) => ({
        institute_id: instituteId,
        ...c,
      })),
      skipDuplicates: true,
    });
  }

  /** Atomically takes the next lead number (call inside the creating transaction). */
  async nextLeadNo(db: Db, instituteId: string): Promise<string> {
    const s = await db.crmSetting.update({
      where: { institute_id: instituteId },
      data: { lead_seq: { increment: 1 } },
    });
    return `${s.lead_prefix}-${String(s.lead_seq).padStart(6, '0')}`;
  }

  async nextSaleNo(db: Db, instituteId: string): Promise<string> {
    const s = await db.crmSetting.update({
      where: { institute_id: instituteId },
      data: { sale_seq: { increment: 1 } },
    });
    return `${s.sale_prefix}-${String(s.sale_seq).padStart(6, '0')}`;
  }

  /** Display names for user ids: login assignments first, then sales profiles, then whoever signed in via SSO. */
  async userNames(
    instituteId: string,
    ids: Array<string | null | undefined>,
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((i): i is string => !!i))];
    const out = new Map<string, string>();
    if (unique.length === 0) return out;
    const [assigned, profiles] = await Promise.all([
      this.prisma.crmUserDynamicRole.findMany({
        where: { institute_id: instituteId, eddva_user_id: { in: unique } },
        select: { eddva_user_id: true, user_name: true },
      }),
      this.prisma.crmSalesperson.findMany({
        where: { institute_id: instituteId, eddva_user_id: { in: unique } },
        select: { eddva_user_id: true, name: true },
      }),
    ]);
    for (const a of assigned) out.set(a.eddva_user_id, a.user_name);
    for (const p of profiles)
      if (!out.has(p.eddva_user_id)) out.set(p.eddva_user_id, p.name);
    const missing = unique.filter((i) => !out.has(i));
    if (missing.length) {
      const sso = await this.prisma.crmSsoSession.findMany({
        where: { institute_id: instituteId, eddva_user_id: { in: missing } },
        orderBy: { created_at: 'desc' },
        select: { eddva_user_id: true, user_name: true },
      });
      for (const s of sso)
        if (!out.has(s.eddva_user_id)) out.set(s.eddva_user_id, s.user_name);
    }
    for (const i of unique) if (!out.has(i)) out.set(i, i);
    return out;
  }

  /**
   * The visibility of a caller who is KEPT TO A BRANCH (a platform Centre Head, or a salesperson bound to one), or undefined for anyone
   * else. Used where the old code looked across the whole institute (duplicate detection, choosing a salesperson).
   */
  async branchKept(actor: CrmActor): Promise<Visibility | undefined> {
    const vis = await this.visibility(actor);
    return !vis.all && vis.branchIds ? vis : undefined;
  }

  /**
   * The branch a new record lands in: the first branch given (the lead's, the assignee's), else on a platform sign-in the caller's own
   * (named, only, or none for a whole-institute grant; 422 BRANCH_REQUIRED if several). A module login keeps its old rule: the branch of
   * the people involved, or none. A branch given to a platform caller must be one they reach, and writable.
   */
  async branchFor(actor: CrmActor, ...given: Array<number | null | undefined>): Promise<number | null> {
    const named = given.find((g) => g != null) ?? null;
    if (!actor.platform) return named;
    return this.scope.branchForCreate(actor, named);
  }

  /** A platform caller may not change what belongs to people of a closed branch (a module login is never refused here). */
  async assertPeopleWritable(actor: CrmActor, userIds: readonly string[]): Promise<void> {
    if (!actor.platform || userIds.length === 0) return;
    const rows = await this.prisma.crmSalesperson.findMany({
      where: { institute_id: actor.institute_id, eddva_user_id: { in: [...new Set(userIds)] }, branch_id: { not: null } },
      select: { branch_id: true },
    });
    for (const b of new Set(rows.map((r) => r.branch_id))) await this.scope.assertWritable(actor, b);
  }

  /** The active login for this user id, or a business error. Only such users can own leads and sales. */
  async requireSalesperson(instituteId: string, userId: string, actor?: CrmActor) {
    if (actor) {
      // a caller kept to a branch can only choose people of that branch (someone else's salesperson is simply not there)
      const kept = await this.branchKept(actor);
      if (kept && !this.canSee(kept, userId)) {
        throw new BusinessException('INVALID_SALESPERSON', 'That user is not an active Sales CRM user in this institute', { user_id: userId });
      }
    }
    const a = await this.prisma.crmUserDynamicRole.findFirst({
      where: {
        institute_id: instituteId,
        eddva_user_id: userId,
        is_active: true,
      },
      select: { eddva_user_id: true, user_name: true },
    });
    if (!a) {
      throw new BusinessException(
        'INVALID_SALESPERSON',
        'That user is not an active Sales CRM user in this institute',
        { user_id: userId },
      );
    }
    return a;
  }

  profileOf(instituteId: string, userId: string) {
    return this.prisma.crmSalesperson.findUnique({
      where: {
        institute_id_eddva_user_id: {
          institute_id: instituteId,
          eddva_user_id: userId,
        },
      },
    });
  }

  /** The user's manager, when they have one. */
  async managerOf(instituteId: string, userId: string): Promise<string | null> {
    return (await this.profileOf(instituteId, userId))?.manager_user_id ?? null;
  }

  /** Everyone below `managerId` in the reporting tree (not including them). */
  async descendantsOf(
    instituteId: string,
    managerId: string,
  ): Promise<string[]> {
    const rows = await this.prisma.crmSalesperson.findMany({
      where: { institute_id: instituteId, manager_user_id: { not: null } },
      select: { eddva_user_id: true, manager_user_id: true },
    });
    const byManager = new Map<string, string[]>();
    for (const r of rows) {
      const list = byManager.get(r.manager_user_id as string) ?? [];
      list.push(r.eddva_user_id);
      byManager.set(r.manager_user_id as string, list);
    }
    const seen = new Set<string>([managerId]);
    const queue = [managerId];
    const result: string[] = [];
    while (queue.length) {
      for (const child of byManager.get(queue.shift() as string) ?? []) {
        if (!seen.has(child)) {
          seen.add(child);
          result.push(child);
          queue.push(child);
        }
      }
    }
    return result;
  }

  /**
   * Whose data this user may see: everyone's (administrators and holders of `team:view_all`), or
   * their own plus that of everybody who reports to them.
   */
  async visibility(actor: CrmActor): Promise<Visibility> {
    // A platform sign-in: the people of the branches the person reaches (plus themselves, for what they created), or everyone for a
    // whole-institute grant. The module's own roles do not apply here: the platform grants decide.
    if (actor.platform) {
      const r = await this.scope.reachOf(actor);
      if (r.unrestricted) return { all: true };
      const people = await this.scope.userIdsIn(actor.institute_id, r.ids);
      return { all: false, ids: [actor.eddva_user_id, ...people], branchIds: r.ids };
    }
    // The module's own login. A salesperson who is bound to a branch is kept to it (a manager or administrator with a branch sees that
    // branch's people, not the whole institute); one with no branch behaves exactly as before.
    const wide = isCrmAdmin(actor) || (await this.access.hasPermission(actor, 'team', 'view_all'));
    const profile = await this.profileOf(actor.institute_id, actor.eddva_user_id);
    if (wide && profile?.branch_id != null) {
      const people = await this.scope.userIdsIn(actor.institute_id, [profile.branch_id]);
      return { all: false, ids: [...new Set([actor.eddva_user_id, ...people])], branchIds: [profile.branch_id] };
    }
    if (wide) {
      return { all: true };
    }
    const below = await this.descendantsOf(
      actor.institute_id,
      actor.eddva_user_id,
    );
    return { all: false, ids: [actor.eddva_user_id, ...below] };
  }

  canSee(vis: Visibility, userId: string | null | undefined): boolean {
    return vis.all || (!!userId && vis.ids.includes(userId));
  }

  /** The user ids a report may cover given an optional requested filter (undefined = everyone). */
  narrow(vis: Visibility, requested?: string | null): string[] | undefined {
    if (requested) {
      if (!this.canSee(vis, requested)) {
        throw new BusinessException(
          'OUT_OF_SCOPE',
          'You can only see your own figures and those of your team',
          { user_id: requested },
        );
      }
      return [requested];
    }
    return vis.all ? undefined : vis.ids;
  }

  isAdmin(actor: CrmPlatformUser): boolean {
    return isCrmAdmin(actor);
  }

  /** Re-derives a lead's `next_follow_up_at` from its pending tasks (the earliest one that is still ahead or overdue). */
  async refreshLeadFollowUp(db: Db, leadId: number): Promise<void> {
    const next = await db.crmTask.findFirst({
      where: { lead_id: leadId, status: 'pending', type: { not: 'reminder' } },
      orderBy: { due_at: 'asc' },
      select: { due_at: true },
    });
    await db.crmLead.update({
      where: { lead_id: leadId },
      data: { next_follow_up_at: next?.due_at ?? null },
    });
  }

  /** Records that something happened on the lead just now (never moves the stamp backwards). */
  async touchLead(db: Db, leadId: number, at: Date): Promise<void> {
    await db.crmLead.updateMany({
      where: {
        lead_id: leadId,
        OR: [{ last_activity_at: null }, { last_activity_at: { lt: at } }],
      },
      data: { last_activity_at: at },
    });
  }

  /**
   * Sales feed approved commission statements, so once a salesperson's month is approved or paid
   * its sales can no longer be added, changed or cancelled — reopen the statement first.
   */
  async assertCommissionOpen(
    db: Db,
    instituteId: string,
    userId: string,
    saleDateYmd: string,
  ): Promise<void> {
    const locked = await db.crmCommission.findFirst({
      where: {
        institute_id: instituteId,
        user_id: userId,
        year: Number(saleDateYmd.slice(0, 4)),
        month: Number(saleDateYmd.slice(5, 7)),
        status: { in: ['approved', 'paid'] },
      },
      select: { status: true, year: true, month: true },
    });
    if (locked) {
      throw new BusinessException(
        'COMMISSION_LOCKED',
        `The ${locked.year}-${String(locked.month).padStart(2, '0')} commission for this salesperson is already ${locked.status}, so its sales are locked`,
        { year: locked.year, month: locked.month, status: locked.status },
        409,
      );
    }
  }
}
