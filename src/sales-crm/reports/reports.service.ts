import { BadRequestException, Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { PdfService } from '../../pdf/pdf.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { trim } from '../common/crm-common';
import { CrmCoreService } from '../common/crm-core.service';
import {
  MONTH_NAMES,
  str,
  achievementPct,
  num,
  r2,
  rate,
} from '../common/crm-logic';
import {
  dateOnly,
  localYmd,
  monthRange,
  monthYmdBounds,
  monthsBetween,
  spanRange,
  yearRange,
  ymdOf,
} from '../common/crm-time.util';

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export interface ReportColumn {
  key: string;
  label: string;
  /** Right-aligned numeric column. */
  numeric?: boolean;
}

export type Cell = string | number | boolean | null;

export interface ReportTable {
  report: string;
  title: string;
  subtitle: string;
  columns: ReportColumn[];
  rows: Array<Record<string, Cell>>;
}

export const REPORT_KEYS = [
  'salesperson-performance',
  'daily-activity',
  'call-tracking',
  'call-log',
  'meeting-tracking',
  'followup-tracking',
  'lead-conversion',
  'pipeline-funnel',
  'target-vs-achievement',
  'monthly-sales',
  'yearly-sales',
  'branch-sales',
  'commission-statement',
  'revenue-tracking',
  'customer-interactions',
  'stale-leads',
] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export class ReportQueryDto {
  @IsOptional() @Matches(YMD) from?: string;
  @IsOptional() @Matches(YMD) to?: string;
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
  @IsOptional() @IsInt() branch_id?: number;
  @IsOptional() @IsInt() @Min(2000) @Max(2100) year?: number;
  @IsOptional() @IsInt() @Min(1) @Max(12) month?: number;
  @IsOptional() @IsIn(['month', 'year']) period?: 'month' | 'year';
  @IsOptional()
  @IsIn(['source', 'category', 'salesperson', 'branch', 'month'])
  group_by?: string;
  @IsOptional() @IsInt() customer_id?: number;
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() @Min(1) @Max(3650) days?: number;
}

const MAX_ROWS = 50000;
const money = (n: number) => r2(n);
const pct = (n: number | null) => (n === null ? null : n);

function esc(v: unknown): string {
  return str(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

@Injectable()
export class CrmReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly pdf: PdfService,
  ) {}

  async build(
    actor: CrmPlatformUser,
    report: string,
    q: ReportQueryDto,
  ): Promise<ReportTable> {
    if (!(REPORT_KEYS as readonly string[]).includes(report)) {
      throw new BadRequestException(
        `Unknown report "${report}". Available: ${REPORT_KEYS.join(', ')}`,
      );
    }
    const settings = await this.core.settings(actor.institute_id);
    const tz = settings.timezone;
    const vis = await this.core.visibility(actor);
    const userScope = this.core.narrow(
      vis,
      q.user_id === 'me' ? actor.eddva_user_id : q.user_id,
    );
    const today = localYmd(new Date(), tz);
    const from = q.from ?? `${today.slice(0, 8)}01`;
    const to = q.to ?? today;
    if (from > to) throw new BadRequestException('from must not be after to');
    const ctx: Ctx = {
      actor,
      q,
      tz,
      today,
      from,
      to,
      users: userScope,
      settings,
      vis,
    };
    switch (report as ReportKey) {
      case 'salesperson-performance':
        return this.performance(ctx);
      case 'daily-activity':
        return this.dailyActivity(ctx);
      case 'call-tracking':
        return this.callTracking(ctx);
      case 'call-log':
        return this.callLog(ctx);
      case 'meeting-tracking':
        return this.meetingTracking(ctx);
      case 'followup-tracking':
        return this.followUps(ctx);
      case 'lead-conversion':
        return this.leadConversion(ctx);
      case 'pipeline-funnel':
        return this.pipelineFunnel(ctx);
      case 'target-vs-achievement':
        return this.targetVsAchievement(ctx);
      case 'monthly-sales':
        return this.monthlySales(ctx);
      case 'yearly-sales':
        return this.yearlySales(ctx);
      case 'branch-sales':
        return this.branchSales(ctx);
      case 'commission-statement':
        return this.commissionStatement(ctx);
      case 'revenue-tracking':
        return this.revenueTracking(ctx);
      case 'customer-interactions':
        return this.customerInteractions(ctx);
      case 'stale-leads':
        return this.staleLeads(ctx);
    }
  }

  // ── Shared pieces ─────────────────────────────────────────────────────────

  private sub(c: Ctx, extra = ''): string {
    return `${c.from} to ${c.to}${extra ? ` · ${extra}` : ''}${c.q.branch_id ? ` · branch #${c.q.branch_id}` : ''}${c.q.user_id ? ' · one salesperson' : ''}`;
  }

  /** The people a per-salesperson report lists: everyone visible (and in the branch) who is a salesperson. */
  private async people(c: Ctx) {
    const logins = await this.prisma.crmUserDynamicRole.findMany({
      where: {
        institute_id: c.actor.institute_id,
        ...(c.users ? { eddva_user_id: { in: c.users } } : {}),
      },
      select: { eddva_user_id: true, user_name: true, is_active: true },
    });
    const profiles = await this.prisma.crmSalesperson.findMany({
      where: { institute_id: c.actor.institute_id },
      include: { branch: { select: { name: true } } },
    });
    const pBy = new Map(profiles.map((p) => [p.eddva_user_id, p]));
    return logins
      .map((l) => ({
        id: l.eddva_user_id,
        name: l.user_name,
        active: l.is_active && (pBy.get(l.eddva_user_id)?.is_active ?? true),
        branch_id: pBy.get(l.eddva_user_id)?.branch_id ?? null,
        branch: pBy.get(l.eddva_user_id)?.branch?.name ?? '',
      }))
      .filter((p) => !c.q.branch_id || p.branch_id === c.q.branch_id)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private userFilter(c: Ctx, people: Array<{ id: string }>): string[] {
    return c.users ? c.users : people.map((p) => p.id);
  }

  private total(
    label: string,
    rows: Array<Record<string, Cell>>,
    keys: string[],
    first: string,
  ): Record<string, Cell> {
    const t: Record<string, Cell> = { [first]: label };
    for (const k of keys)
      t[k] = r2(
        rows.reduce((n, r) => n + (typeof r[k] === 'number' ? r[k] : 0), 0),
      );
    return t;
  }

  // ── Reports ───────────────────────────────────────────────────────────────

  private async performance(c: Ctx): Promise<ReportTable> {
    const inst = c.actor.institute_id;
    const people = await this.people(c);
    const ids = this.userFilter(c, people);
    const r = spanRange(c.from, c.to, c.tz);
    const now = new Date();
    const [assigned, converted, lost, acts, done, overdue, sales] =
      await Promise.all([
        this.prisma.crmLead.groupBy({
          by: ['assigned_to'],
          where: {
            institute_id: inst,
            assigned_to: { in: ids },
            created_at: { gte: r.start, lt: r.end },
          },
          _count: { _all: true },
        }),
        this.prisma.crmLead.groupBy({
          by: ['assigned_to'],
          where: {
            institute_id: inst,
            assigned_to: { in: ids },
            converted_at: { gte: r.start, lt: r.end },
          },
          _count: { _all: true },
        }),
        this.prisma.crmLead.groupBy({
          by: ['assigned_to'],
          where: {
            institute_id: inst,
            assigned_to: { in: ids },
            lost_at: { gte: r.start, lt: r.end },
          },
          _count: { _all: true },
        }),
        this.prisma.crmActivity.groupBy({
          by: ['user_id', 'type'],
          where: {
            institute_id: inst,
            user_id: { in: ids },
            occurred_at: { gte: r.start, lt: r.end },
          },
          _count: { _all: true },
        }),
        this.prisma.crmTask.groupBy({
          by: ['assigned_to'],
          where: {
            institute_id: inst,
            assigned_to: { in: ids },
            status: 'completed',
            completed_at: { gte: r.start, lt: r.end },
          },
          _count: { _all: true },
        }),
        this.prisma.crmTask.groupBy({
          by: ['assigned_to'],
          where: {
            institute_id: inst,
            assigned_to: { in: ids },
            status: 'pending',
            due_at: { lt: now },
          },
          _count: { _all: true },
        }),
        this.prisma.crmSale.groupBy({
          by: ['user_id'],
          where: {
            institute_id: inst,
            user_id: { in: ids },
            status: 'active',
            sale_date: { gte: dateOnly(c.from), lte: dateOnly(c.to) },
          },
          _sum: { amount: true },
          _count: { _all: true },
        }),
      ]);
    const m = (
      rows: Array<{ assigned_to: string | null; _count: { _all: number } }>,
    ) => new Map(rows.map((x) => [x.assigned_to as string, x._count._all]));
    const aBy = m(assigned),
      cBy = m(converted),
      lBy = m(lost),
      dBy = m(done),
      oBy = m(overdue);
    const act = (u: string, t: string) =>
      acts.find((a) => a.user_id === u && a.type === t)?._count._all ?? 0;
    const sBy = new Map(sales.map((s) => [s.user_id, s]));
    const rows = people
      .filter(
        (p) =>
          c.users ||
          p.active ||
          (aBy.get(p.id) ?? 0) + (sBy.get(p.id)?._count._all ?? 0) > 0,
      )
      .map((p): Record<string, Cell> => {
        const conv = cBy.get(p.id) ?? 0;
        const lostN = lBy.get(p.id) ?? 0;
        const rev = num(sBy.get(p.id)?._sum.amount);
        return {
          salesperson: p.name,
          branch: p.branch,
          leads_assigned: aBy.get(p.id) ?? 0,
          calls: act(p.id, 'call'),
          meetings: act(p.id, 'meeting'),
          visits: act(p.id, 'visit'),
          followups_done: dBy.get(p.id) ?? 0,
          overdue_followups: oBy.get(p.id) ?? 0,
          conversions: conv,
          lost: lostN,
          win_rate: pct(rate(conv, conv + lostN)),
          revenue: money(rev),
          avg_deal:
            conv > 0 || (sBy.get(p.id)?._count._all ?? 0) > 0
              ? money(rev / (sBy.get(p.id)?._count._all || 1))
              : null,
        };
      });
    rows.push(
      this.total(
        'Total',
        rows,
        [
          'leads_assigned',
          'calls',
          'meetings',
          'visits',
          'followups_done',
          'overdue_followups',
          'conversions',
          'lost',
          'revenue',
        ],
        'salesperson',
      ),
    );
    return {
      report: 'salesperson-performance',
      title: 'Salesperson-wise performance',
      subtitle: this.sub(c, 'win rate = conversions ÷ (conversions + lost)'),
      columns: [
        { key: 'salesperson', label: 'Salesperson' },
        { key: 'branch', label: 'Branch' },
        { key: 'leads_assigned', label: 'New leads', numeric: true },
        { key: 'calls', label: 'Calls', numeric: true },
        { key: 'meetings', label: 'Meetings', numeric: true },
        { key: 'visits', label: 'Visits', numeric: true },
        { key: 'followups_done', label: 'Follow-ups done', numeric: true },
        { key: 'overdue_followups', label: 'Overdue now', numeric: true },
        { key: 'conversions', label: 'Converted', numeric: true },
        { key: 'lost', label: 'Lost', numeric: true },
        { key: 'win_rate', label: 'Win rate %', numeric: true },
        { key: 'revenue', label: 'Revenue', numeric: true },
        { key: 'avg_deal', label: 'Avg deal', numeric: true },
      ],
      rows,
    };
  }

  private async dailyActivity(c: Ctx): Promise<ReportTable> {
    const inst = c.actor.institute_id;
    const r = spanRange(c.from, c.to, c.tz);
    const people = await this.people(c);
    const ids = this.userFilter(c, people);
    const nameOf = new Map(people.map((p) => [p.id, p.name]));
    const [acts, leads, tasks, sales] = await Promise.all([
      this.prisma.crmActivity.findMany({
        where: {
          institute_id: inst,
          user_id: { in: ids },
          occurred_at: { gte: r.start, lt: r.end },
        },
        select: {
          user_id: true,
          type: true,
          occurred_at: true,
          duration_minutes: true,
        },
        take: MAX_ROWS,
      }),
      this.prisma.crmLead.findMany({
        where: {
          institute_id: inst,
          created_by: { in: ids },
          created_at: { gte: r.start, lt: r.end },
        },
        select: { created_by: true, created_at: true },
        take: MAX_ROWS,
      }),
      this.prisma.crmTask.findMany({
        where: {
          institute_id: inst,
          assigned_to: { in: ids },
          status: 'completed',
          completed_at: { gte: r.start, lt: r.end },
        },
        select: { assigned_to: true, completed_at: true },
        take: MAX_ROWS,
      }),
      this.prisma.crmSale.findMany({
        where: {
          institute_id: inst,
          user_id: { in: ids },
          status: 'active',
          sale_date: { gte: dateOnly(c.from), lte: dateOnly(c.to) },
        },
        select: { user_id: true, sale_date: true, amount: true },
      }),
    ]);
    type Row = {
      date: string;
      user: string;
      calls: number;
      meetings: number;
      visits: number;
      other: number;
      total: number;
      call_minutes: number;
      new_leads: number;
      followups_done: number;
      revenue: number;
    };
    const map = new Map<string, Row>();
    const get = (date: string, user: string): Row => {
      const k = `${date}|${user}`;
      let row = map.get(k);
      if (!row) {
        row = {
          date,
          user,
          calls: 0,
          meetings: 0,
          visits: 0,
          other: 0,
          total: 0,
          call_minutes: 0,
          new_leads: 0,
          followups_done: 0,
          revenue: 0,
        };
        map.set(k, row);
      }
      return row;
    };
    for (const a of acts) {
      const row = get(localYmd(a.occurred_at, c.tz), a.user_id);
      row.total += 1;
      if (a.type === 'call') {
        row.calls += 1;
        row.call_minutes += a.duration_minutes ?? 0;
      } else if (a.type === 'meeting') row.meetings += 1;
      else if (a.type === 'visit') row.visits += 1;
      else row.other += 1;
    }
    for (const l of leads)
      get(localYmd(l.created_at, c.tz), l.created_by).new_leads += 1;
    for (const t of tasks)
      get(
        localYmd(t.completed_at as Date, c.tz),
        t.assigned_to,
      ).followups_done += 1;
    for (const s of sales)
      get(ymdOf(s.sale_date) as string, s.user_id).revenue += num(s.amount);
    const unknown = [...map.values()]
      .map((x) => x.user)
      .filter((u) => !nameOf.has(u));
    const extra = await this.core.userNames(inst, unknown);
    const rows = [...map.values()]
      .sort(
        (a, b) =>
          (a.date === b.date ? 0 : a.date < b.date ? 1 : -1) ||
          (nameOf.get(a.user) ?? extra.get(a.user) ?? a.user).localeCompare(
            nameOf.get(b.user) ?? extra.get(b.user) ?? b.user,
          ),
      )
      .map((x): Record<string, Cell> => ({
        date: x.date,
        salesperson: nameOf.get(x.user) ?? extra.get(x.user) ?? x.user,
        calls: x.calls,
        meetings: x.meetings,
        visits: x.visits,
        other: x.other,
        total: x.total,
        call_minutes: x.call_minutes,
        new_leads: x.new_leads,
        followups_done: x.followups_done,
        revenue: money(x.revenue),
      }));
    return {
      report: 'daily-activity',
      title: 'Daily sales activities',
      subtitle: this.sub(c),
      columns: [
        { key: 'date', label: 'Date' },
        { key: 'salesperson', label: 'Salesperson' },
        { key: 'calls', label: 'Calls', numeric: true },
        { key: 'call_minutes', label: 'Call min', numeric: true },
        { key: 'meetings', label: 'Meetings', numeric: true },
        { key: 'visits', label: 'Visits', numeric: true },
        { key: 'other', label: 'Other', numeric: true },
        { key: 'total', label: 'Activities', numeric: true },
        { key: 'new_leads', label: 'New leads', numeric: true },
        { key: 'followups_done', label: 'Follow-ups done', numeric: true },
        { key: 'revenue', label: 'Revenue', numeric: true },
      ],
      rows,
    };
  }

  private async callTracking(c: Ctx): Promise<ReportTable> {
    const r = spanRange(c.from, c.to, c.tz);
    const people = await this.people(c);
    const ids = this.userFilter(c, people);
    const calls = await this.prisma.crmActivity.findMany({
      where: {
        institute_id: c.actor.institute_id,
        type: 'call',
        user_id: { in: ids },
        occurred_at: { gte: r.start, lt: r.end },
      },
      select: {
        user_id: true,
        direction: true,
        outcome: true,
        duration_minutes: true,
        lead_id: true,
      },
      take: MAX_ROWS,
    });
    const rows = people
      .map((p): Record<string, Cell> | null => {
        const mine = calls.filter((x) => x.user_id === p.id);
        if (mine.length === 0 && !c.users) return null;
        const connected = mine.filter((x) => x.outcome === 'connected');
        const minutes = mine.reduce((n, x) => n + (x.duration_minutes ?? 0), 0);
        return {
          salesperson: p.name,
          total_calls: mine.length,
          outbound: mine.filter((x) => x.direction !== 'inbound').length,
          inbound: mine.filter((x) => x.direction === 'inbound').length,
          connected: connected.length,
          no_answer: mine.filter((x) => x.outcome === 'no_answer').length,
          busy_or_voicemail: mine.filter(
            (x) => x.outcome === 'busy' || x.outcome === 'voicemail',
          ).length,
          other: mine.filter(
            (x) =>
              x.outcome !== null &&
              !['connected', 'no_answer', 'busy', 'voicemail'].includes(
                x.outcome,
              ),
          ).length,
          connect_rate: pct(rate(connected.length, mine.length)),
          total_minutes: minutes,
          avg_minutes: connected.length
            ? r2(
                connected.reduce((n, x) => n + (x.duration_minutes ?? 0), 0) /
                  connected.length,
              )
            : null,
          leads_called: new Set(
            mine.filter((x) => x.lead_id).map((x) => x.lead_id),
          ).size,
        };
      })
      .filter((x): x is Record<string, Cell> => x !== null);
    rows.push(
      this.total(
        'Total',
        rows,
        [
          'total_calls',
          'outbound',
          'inbound',
          'connected',
          'no_answer',
          'busy_or_voicemail',
          'other',
          'total_minutes',
          'leads_called',
        ],
        'salesperson',
      ),
    );
    return {
      report: 'call-tracking',
      title: 'Call tracking',
      subtitle: this.sub(c),
      columns: [
        { key: 'salesperson', label: 'Salesperson' },
        { key: 'total_calls', label: 'Calls', numeric: true },
        { key: 'outbound', label: 'Outbound', numeric: true },
        { key: 'inbound', label: 'Inbound', numeric: true },
        { key: 'connected', label: 'Connected', numeric: true },
        { key: 'no_answer', label: 'No answer', numeric: true },
        { key: 'busy_or_voicemail', label: 'Busy / voicemail', numeric: true },
        { key: 'other', label: 'Other', numeric: true },
        { key: 'connect_rate', label: 'Connect %', numeric: true },
        { key: 'total_minutes', label: 'Talk min', numeric: true },
        { key: 'avg_minutes', label: 'Avg connected min', numeric: true },
        { key: 'leads_called', label: 'Leads called', numeric: true },
      ],
      rows,
    };
  }

  private async callLog(c: Ctx): Promise<ReportTable> {
    const r = spanRange(c.from, c.to, c.tz);
    const people = await this.people(c);
    const ids = this.userFilter(c, people);
    const calls = await this.prisma.crmActivity.findMany({
      where: {
        institute_id: c.actor.institute_id,
        type: 'call',
        user_id: { in: ids },
        occurred_at: { gte: r.start, lt: r.end },
      },
      include: { lead: { select: { lead_no: true, name: true, phone: true } } },
      orderBy: { occurred_at: 'desc' },
      take: 5000,
    });
    return {
      report: 'call-log',
      title: 'Call log',
      subtitle: this.sub(c),
      columns: [
        { key: 'when', label: 'When (UTC)' },
        { key: 'salesperson', label: 'Salesperson' },
        { key: 'lead', label: 'Lead' },
        { key: 'phone', label: 'Phone' },
        { key: 'direction', label: 'Direction' },
        { key: 'outcome', label: 'Outcome' },
        { key: 'minutes', label: 'Minutes', numeric: true },
        { key: 'notes', label: 'Notes' },
      ],
      rows: calls.map((a) => ({
        when: a.occurred_at.toISOString().slice(0, 16).replace('T', ' '),
        salesperson: a.user_name,
        lead: a.lead ? `${a.lead.name} (${a.lead.lead_no})` : '',
        phone: a.lead?.phone ?? '',
        direction: a.direction ?? '',
        outcome: a.outcome ?? '',
        minutes: a.duration_minutes,
        notes: a.notes ?? '',
      })),
    };
  }

  private async meetingTracking(c: Ctx): Promise<ReportTable> {
    const inst = c.actor.institute_id;
    const r = spanRange(c.from, c.to, c.tz);
    const people = await this.people(c);
    const ids = this.userFilter(c, people);
    const now = new Date();
    const [tasks, logged] = await Promise.all([
      this.prisma.crmTask.findMany({
        where: {
          institute_id: inst,
          type: { in: ['meeting', 'demo'] },
          assigned_to: { in: ids },
          due_at: { gte: r.start, lt: r.end },
        },
        select: { assigned_to: true, status: true, due_at: true },
        take: MAX_ROWS,
      }),
      this.prisma.crmActivity.groupBy({
        by: ['user_id'],
        where: {
          institute_id: inst,
          type: { in: ['meeting', 'visit', 'demo'] },
          user_id: { in: ids },
          occurred_at: { gte: r.start, lt: r.end },
        },
        _count: { _all: true },
      }),
    ]);
    const lBy = new Map(logged.map((x) => [x.user_id, x._count._all]));
    const rows = people
      .map((p): Record<string, Cell> | null => {
        const mine = tasks.filter((t) => t.assigned_to === p.id);
        if (mine.length === 0 && !(lBy.get(p.id) ?? 0) && !c.users) return null;
        const held = mine.filter((t) => t.status === 'completed').length;
        const cancelled = mine.filter((t) => t.status === 'cancelled').length;
        const missed = mine.filter(
          (t) => t.status === 'pending' && t.due_at < now,
        ).length;
        const upcoming = mine.filter(
          (t) => t.status === 'pending' && t.due_at >= now,
        ).length;
        return {
          salesperson: p.name,
          scheduled: mine.length,
          held,
          cancelled,
          missed,
          upcoming,
          held_rate: pct(rate(held, mine.length - cancelled - upcoming)),
          logged_meetings: lBy.get(p.id) ?? 0,
        };
      })
      .filter((x): x is Record<string, Cell> => x !== null);
    rows.push(
      this.total(
        'Total',
        rows,
        [
          'scheduled',
          'held',
          'cancelled',
          'missed',
          'upcoming',
          'logged_meetings',
        ],
        'salesperson',
      ),
    );
    return {
      report: 'meeting-tracking',
      title: 'Meeting tracking',
      subtitle: this.sub(
        c,
        'held % = held ÷ (scheduled − cancelled − upcoming)',
      ),
      columns: [
        { key: 'salesperson', label: 'Salesperson' },
        { key: 'scheduled', label: 'Scheduled', numeric: true },
        { key: 'held', label: 'Held', numeric: true },
        { key: 'cancelled', label: 'Cancelled', numeric: true },
        { key: 'missed', label: 'Missed (not done)', numeric: true },
        { key: 'upcoming', label: 'Upcoming', numeric: true },
        { key: 'held_rate', label: 'Held %', numeric: true },
        {
          key: 'logged_meetings',
          label: 'Logged meetings / visits',
          numeric: true,
        },
      ],
      rows,
    };
  }

  private async followUps(c: Ctx): Promise<ReportTable> {
    const r = spanRange(c.from, c.to, c.tz);
    const people = await this.people(c);
    const ids = this.userFilter(c, people);
    const now = new Date();
    const tasks = await this.prisma.crmTask.findMany({
      where: {
        institute_id: c.actor.institute_id,
        type: { not: 'reminder' },
        assigned_to: { in: ids },
        due_at: { gte: r.start, lt: r.end },
        status: { not: 'cancelled' },
      },
      select: {
        assigned_to: true,
        status: true,
        due_at: true,
        completed_at: true,
        escalation_level: true,
      },
      take: MAX_ROWS,
    });
    const rows = people
      .map((p): Record<string, Cell> | null => {
        const mine = tasks.filter((t) => t.assigned_to === p.id);
        if (mine.length === 0 && !c.users) return null;
        const done = mine.filter((t) => t.status === 'completed');
        const onTime = done.filter(
          (t) => (t.completed_at as Date) <= t.due_at,
        ).length;
        const late = done.length - onTime;
        const overdue = mine.filter(
          (t) => t.status === 'pending' && t.due_at < now,
        ).length;
        const lateHours = done
          .filter((t) => (t.completed_at as Date) > t.due_at)
          .map(
            (t) =>
              ((t.completed_at as Date).getTime() - t.due_at.getTime()) /
              3600000,
          );
        return {
          salesperson: p.name,
          due: mine.length,
          completed: done.length,
          on_time: onTime,
          late,
          pending_upcoming: mine.filter(
            (t) => t.status === 'pending' && t.due_at >= now,
          ).length,
          overdue,
          escalated: mine.filter((t) => t.escalation_level > 0).length,
          on_time_rate: pct(
            rate(
              onTime,
              mine.length -
                mine.filter((t) => t.status === 'pending' && t.due_at >= now)
                  .length,
            ),
          ),
          avg_delay_hours: lateHours.length
            ? r2(lateHours.reduce((a, b) => a + b, 0) / lateHours.length)
            : null,
        };
      })
      .filter((x): x is Record<string, Cell> => x !== null);
    rows.push(
      this.total(
        'Total',
        rows,
        [
          'due',
          'completed',
          'on_time',
          'late',
          'pending_upcoming',
          'overdue',
          'escalated',
        ],
        'salesperson',
      ),
    );
    return {
      report: 'followup-tracking',
      title: 'Follow-up tracking',
      subtitle: this.sub(
        c,
        'follow-ups, calls, demos and meetings that fell due in the period',
      ),
      columns: [
        { key: 'salesperson', label: 'Salesperson' },
        { key: 'due', label: 'Due', numeric: true },
        { key: 'completed', label: 'Completed', numeric: true },
        { key: 'on_time', label: 'On time', numeric: true },
        { key: 'late', label: 'Late', numeric: true },
        { key: 'pending_upcoming', label: 'Not yet due', numeric: true },
        { key: 'overdue', label: 'Overdue', numeric: true },
        { key: 'escalated', label: 'Escalated', numeric: true },
        { key: 'on_time_rate', label: 'On-time %', numeric: true },
        { key: 'avg_delay_hours', label: 'Avg delay (h)', numeric: true },
      ],
      rows,
    };
  }

  private async leadConversion(c: Ctx): Promise<ReportTable> {
    const inst = c.actor.institute_id;
    const r = spanRange(c.from, c.to, c.tz);
    const groupBy = c.q.group_by ?? 'source';
    const leads = await this.prisma.crmLead.findMany({
      where: {
        institute_id: inst,
        created_at: { gte: r.start, lt: r.end },
        ...(c.q.branch_id ? { branch_id: c.q.branch_id } : {}),
        ...(c.users
          ? {
              OR: [
                { assigned_to: { in: c.users } },
                { assigned_to: null, created_by: { in: c.users } },
                ...(!c.vis.all && c.vis.branchIds?.length ? [{ assigned_to: null, branch_id: { in: c.vis.branchIds } }] : []),
              ],
            }
          : {}),
      },
      select: {
        status: true,
        created_at: true,
        converted_at: true,
        won_value: true,
        expected_value: true,
        source: { select: { name: true } },
        category: { select: { name: true } },
        branch: { select: { name: true } },
        assigned_to: true,
      },
      take: MAX_ROWS,
    });
    const names = await this.core.userNames(
      inst,
      leads.map((l) => l.assigned_to),
    );
    const keyOf = (l: (typeof leads)[number]): string =>
      groupBy === 'source'
        ? (l.source?.name ?? '(no source)')
        : groupBy === 'category'
          ? (l.category?.name ?? '(no category)')
          : groupBy === 'branch'
            ? (l.branch?.name ?? '(no branch)')
            : groupBy === 'month'
              ? localYmd(l.created_at, c.tz).slice(0, 7)
              : l.assigned_to
                ? (names.get(l.assigned_to) ?? l.assigned_to)
                : '(unassigned)';
    const groups = new Map<
      string,
      {
        n: number;
        won: number;
        lost: number;
        open: number;
        value: number;
        days: number;
        wonN: number;
      }
    >();
    for (const l of leads) {
      const k = keyOf(l);
      const g = groups.get(k) ?? {
        n: 0,
        won: 0,
        lost: 0,
        open: 0,
        value: 0,
        days: 0,
        wonN: 0,
      };
      g.n += 1;
      if (l.status === 'won') {
        g.won += 1;
        g.value += num(l.won_value);
        if (l.converted_at) {
          g.days +=
            (l.converted_at.getTime() - l.created_at.getTime()) / 86400000;
          g.wonN += 1;
        }
      } else if (l.status === 'lost') g.lost += 1;
      else g.open += 1;
      groups.set(k, g);
    }
    const label =
      {
        source: 'Lead source',
        category: 'Category',
        salesperson: 'Salesperson',
        branch: 'Branch',
        month: 'Month',
      }[groupBy] ?? 'Group';
    const rows = [...groups.entries()]
      .sort((a, b) =>
        groupBy === 'month' ? a[0].localeCompare(b[0]) : b[1].n - a[1].n,
      )
      .map(([k, g]): Record<string, Cell> => ({
        group: k,
        leads: g.n,
        converted: g.won,
        lost: g.lost,
        still_open: g.open,
        conversion_rate: pct(rate(g.won, g.n)),
        win_rate: pct(rate(g.won, g.won + g.lost)),
        avg_days_to_convert: g.wonN ? r2(g.days / g.wonN) : null,
        converted_value: money(g.value),
      }));
    const t = this.total(
      'Total',
      rows,
      ['leads', 'converted', 'lost', 'still_open', 'converted_value'],
      'group',
    );
    t.conversion_rate = pct(rate(t.converted as number, t.leads as number));
    t.win_rate = pct(
      rate(t.converted as number, (t.converted as number) + (t.lost as number)),
    );
    rows.push(t);
    return {
      report: 'lead-conversion',
      title: `Lead conversion by ${label.toLowerCase()}`,
      subtitle: this.sub(
        c,
        'leads created in the period and where they stand now',
      ),
      columns: [
        { key: 'group', label },
        { key: 'leads', label: 'Leads', numeric: true },
        { key: 'converted', label: 'Converted', numeric: true },
        { key: 'lost', label: 'Lost', numeric: true },
        { key: 'still_open', label: 'Still open', numeric: true },
        { key: 'conversion_rate', label: 'Conversion %', numeric: true },
        { key: 'win_rate', label: 'Win rate %', numeric: true },
        {
          key: 'avg_days_to_convert',
          label: 'Avg days to convert',
          numeric: true,
        },
        { key: 'converted_value', label: 'Converted value', numeric: true },
      ],
      rows,
    };
  }

  private async pipelineFunnel(c: Ctx): Promise<ReportTable> {
    const inst = c.actor.institute_id;
    const stages = await this.prisma.crmStage.findMany({
      where: { institute_id: inst, is_active: true },
      orderBy: [{ position: 'asc' }, { stage_id: 'asc' }],
    });
    const leads = await this.prisma.crmLead.findMany({
      where: {
        institute_id: inst,
        archived_at: null,
        ...(c.q.branch_id ? { branch_id: c.q.branch_id } : {}),
        ...(c.users
          ? {
              OR: [
                { assigned_to: { in: c.users } },
                { assigned_to: null, created_by: { in: c.users } },
              ],
            }
          : {}),
      },
      select: {
        stage_id: true,
        status: true,
        expected_value: true,
        won_value: true,
        created_at: true,
      },
      take: MAX_ROWS,
    });
    const now = Date.now();
    const rows = stages.map((s): Record<string, Cell> => {
      const mine = leads.filter((l) => l.stage_id === s.stage_id);
      const value = mine.reduce(
        (n, l) =>
          n + (s.kind === 'won' ? num(l.won_value) : num(l.expected_value)),
        0,
      );
      return {
        stage: s.name,
        type: s.kind,
        probability: s.probability,
        leads: mine.length,
        value: money(value),
        weighted_value:
          s.kind === 'open'
            ? money((value * s.probability) / 100)
            : s.kind === 'won'
              ? money(value)
              : 0,
        avg_age_days: mine.length
          ? r2(
              mine.reduce(
                (n, l) => n + (now - l.created_at.getTime()) / 86400000,
                0,
              ) / mine.length,
            )
          : null,
      };
    });
    const openRows = rows.filter((x) => x.type === 'open');
    const t = this.total(
      'Open pipeline',
      openRows,
      ['leads', 'value', 'weighted_value'],
      'stage',
    );
    rows.push(t);
    return {
      report: 'pipeline-funnel',
      title: 'Pipeline funnel (current position)',
      subtitle: `As of ${c.today}${c.q.branch_id ? ` · branch #${c.q.branch_id}` : ''} · weighted value = expected value × stage probability`,
      columns: [
        { key: 'stage', label: 'Stage' },
        { key: 'type', label: 'Type' },
        { key: 'probability', label: 'Probability %', numeric: true },
        { key: 'leads', label: 'Leads', numeric: true },
        { key: 'value', label: 'Value', numeric: true },
        { key: 'weighted_value', label: 'Weighted value', numeric: true },
        { key: 'avg_age_days', label: 'Avg age (days)', numeric: true },
      ],
      rows,
    };
  }

  private async targetVsAchievement(c: Ctx): Promise<ReportTable> {
    const inst = c.actor.institute_id;
    const period = c.q.period ?? 'month';
    const nowYm = c.today.slice(0, 7);
    const year = c.q.year ?? Number(c.today.slice(0, 4));
    const month = c.q.month ?? Number(nowYm.slice(5, 7));
    const range =
      period === 'year' ? yearRange(year, c.tz) : monthRange(year, month, c.tz);
    const people = await this.people(c);
    const ids = this.userFilter(c, people);
    const [targets, sales, conv, leads, acts] = await Promise.all([
      this.prisma.crmTarget.findMany({
        where: {
          institute_id: inst,
          user_id: { in: ids },
          year,
          ...(period === 'month' ? { period: 'month', month } : {}),
        },
      }),
      this.prisma.crmSale.groupBy({
        by: ['user_id'],
        where: {
          institute_id: inst,
          user_id: { in: ids },
          status: 'active',
          sale_date: { gte: dateOnly(range.from), lte: dateOnly(range.to) },
        },
        _sum: { amount: true },
      }),
      this.prisma.crmLead.groupBy({
        by: ['assigned_to'],
        where: {
          institute_id: inst,
          assigned_to: { in: ids },
          converted_at: { gte: range.start, lt: range.end },
        },
        _count: { _all: true },
      }),
      this.prisma.crmLead.groupBy({
        by: ['assigned_to'],
        where: {
          institute_id: inst,
          assigned_to: { in: ids },
          created_at: { gte: range.start, lt: range.end },
        },
        _count: { _all: true },
      }),
      this.prisma.crmActivity.groupBy({
        by: ['user_id', 'type'],
        where: {
          institute_id: inst,
          user_id: { in: ids },
          type: { in: ['call', 'meeting'] },
          occurred_at: { gte: range.start, lt: range.end },
        },
        _count: { _all: true },
      }),
    ]);
    const rows = people
      .map((p): Record<string, Cell> | null => {
        const mine = targets.filter((t) => t.user_id === p.id);
        // A yearly target wins; otherwise the sum of that year's monthly targets.
        const yearly = mine.find((t) => t.period === 'year');
        const monthly = mine.filter((t) => t.period === 'month');
        const sum = (
          k:
            | 'revenue_target'
            | 'conversion_target'
            | 'lead_target'
            | 'call_target'
            | 'meeting_target',
        ) =>
          period === 'month'
            ? num(mine[0]?.[k])
            : yearly
              ? num(yearly[k])
              : monthly.reduce((n, t) => n + num(t[k]), 0);
        const revT = sum('revenue_target'),
          convT = sum('conversion_target'),
          leadT = sum('lead_target'),
          callT = sum('call_target'),
          meetT = sum('meeting_target');
        const rev = num(sales.find((s) => s.user_id === p.id)?._sum.amount);
        const convA =
          conv.find((x) => x.assigned_to === p.id)?._count._all ?? 0;
        const leadA =
          leads.find((x) => x.assigned_to === p.id)?._count._all ?? 0;
        const callA =
          acts.find((a) => a.user_id === p.id && a.type === 'call')?._count
            ._all ?? 0;
        const meetA =
          acts.find((a) => a.user_id === p.id && a.type === 'meeting')?._count
            ._all ?? 0;
        if (!c.users && !p.active && rev === 0 && revT === 0) return null;
        return {
          salesperson: p.name,
          branch: p.branch,
          revenue_target: money(revT),
          revenue_actual: money(rev),
          revenue_pct: pct(achievementPct(rev, revT)),
          conversion_target: convT,
          conversions: convA,
          conversion_pct: pct(achievementPct(convA, convT)),
          lead_target: leadT,
          leads: leadA,
          lead_pct: pct(achievementPct(leadA, leadT)),
          call_target: callT,
          calls: callA,
          call_pct: pct(achievementPct(callA, callT)),
          meeting_target: meetT,
          meetings: meetA,
          meeting_pct: pct(achievementPct(meetA, meetT)),
        };
      })
      .filter((x): x is Record<string, Cell> => x !== null);
    const t = this.total(
      'Total',
      rows,
      [
        'revenue_target',
        'revenue_actual',
        'conversion_target',
        'conversions',
        'lead_target',
        'leads',
        'call_target',
        'calls',
        'meeting_target',
        'meetings',
      ],
      'salesperson',
    );
    t.revenue_pct = pct(
      achievementPct(t.revenue_actual as number, t.revenue_target as number),
    );
    t.conversion_pct = pct(
      achievementPct(t.conversions as number, t.conversion_target as number),
    );
    t.lead_pct = pct(
      achievementPct(t.leads as number, t.lead_target as number),
    );
    t.call_pct = pct(
      achievementPct(t.calls as number, t.call_target as number),
    );
    t.meeting_pct = pct(
      achievementPct(t.meetings as number, t.meeting_target as number),
    );
    rows.push(t);
    return {
      report: 'target-vs-achievement',
      title: `Target vs achievement — ${period === 'year' ? year : `${MONTH_NAMES[month - 1]} ${year}`}`,
      subtitle: `${range.from} to ${range.to}${c.q.branch_id ? ` · branch #${c.q.branch_id}` : ''}`,
      columns: [
        { key: 'salesperson', label: 'Salesperson' },
        { key: 'branch', label: 'Branch' },
        { key: 'revenue_target', label: 'Revenue target', numeric: true },
        { key: 'revenue_actual', label: 'Revenue', numeric: true },
        { key: 'revenue_pct', label: 'Revenue %', numeric: true },
        { key: 'conversion_target', label: 'Conv. target', numeric: true },
        { key: 'conversions', label: 'Conversions', numeric: true },
        { key: 'conversion_pct', label: 'Conv. %', numeric: true },
        { key: 'lead_target', label: 'Lead target', numeric: true },
        { key: 'leads', label: 'Leads', numeric: true },
        { key: 'lead_pct', label: 'Lead %', numeric: true },
        { key: 'call_target', label: 'Call target', numeric: true },
        { key: 'calls', label: 'Calls', numeric: true },
        { key: 'call_pct', label: 'Call %', numeric: true },
        { key: 'meeting_target', label: 'Meeting target', numeric: true },
        { key: 'meetings', label: 'Meetings', numeric: true },
        { key: 'meeting_pct', label: 'Meeting %', numeric: true },
      ],
      rows,
    };
  }

  private async salesBetween(c: Ctx, from: string, to: string) {
    const inst = c.actor.institute_id;
    const where = {
      institute_id: inst,
      sale_date: { gte: dateOnly(from), lte: dateOnly(to) },
      ...(c.users ? { user_id: { in: c.users } } : {}),
      ...(c.q.branch_id ? { branch_id: c.q.branch_id } : {}),
    };
    return this.prisma.crmSale.findMany({
      where,
      select: {
        sale_id: true,
        sale_date: true,
        amount: true,
        status: true,
        payments: { select: { amount: true, paid_on: true } },
      },
      take: MAX_ROWS,
    });
  }

  private async monthlySales(c: Ctx): Promise<ReportTable> {
    const year = c.q.year ?? Number(c.today.slice(0, 4));
    const sales = await this.salesBetween(c, `${year}-01-01`, `${year}-12-31`);
    const rows: Array<Record<string, Cell>> = MONTH_NAMES.map((name, i) => {
      const key = `${year}-${String(i + 1).padStart(2, '0')}`;
      const mine = sales.filter((s) =>
        (ymdOf(s.sale_date) as string).startsWith(key),
      );
      const active = mine.filter((s) => s.status === 'active');
      const booked = active.reduce((n, s) => n + num(s.amount), 0);
      const collected = active.reduce(
        (n, s) => n + s.payments.reduce((m, p) => m + num(p.amount), 0),
        0,
      );
      return {
        month: `${name} ${year}`,
        sales_count: active.length,
        booked: money(booked),
        collected: money(collected),
        outstanding: money(booked - collected),
        cancelled_count: mine.length - active.length,
        cancelled_amount: money(
          mine
            .filter((s) => s.status !== 'active')
            .reduce((n, s) => n + num(s.amount), 0),
        ),
        avg_sale: active.length ? money(booked / active.length) : null,
      };
    });
    rows.push(
      this.total(
        'Total',
        rows,
        [
          'sales_count',
          'booked',
          'collected',
          'outstanding',
          'cancelled_count',
          'cancelled_amount',
        ],
        'month',
      ),
    );
    return {
      report: 'monthly-sales',
      title: `Monthly sales report — ${year}`,
      subtitle: `collected = payments received against that month's sales${c.q.branch_id ? ` · branch #${c.q.branch_id}` : ''}${c.q.user_id ? ' · one salesperson' : ''}`,
      columns: [
        { key: 'month', label: 'Month' },
        { key: 'sales_count', label: 'Sales', numeric: true },
        { key: 'booked', label: 'Booked', numeric: true },
        { key: 'collected', label: 'Collected', numeric: true },
        { key: 'outstanding', label: 'Outstanding', numeric: true },
        { key: 'cancelled_count', label: 'Cancelled', numeric: true },
        { key: 'cancelled_amount', label: 'Cancelled value', numeric: true },
        { key: 'avg_sale', label: 'Avg sale', numeric: true },
      ],
      rows,
    };
  }

  private async yearlySales(c: Ctx): Promise<ReportTable> {
    const last = c.q.year ?? Number(c.today.slice(0, 4));
    const first = last - 4;
    const sales = await this.salesBetween(c, `${first}-01-01`, `${last}-12-31`);
    const rows: Array<Record<string, Cell>> = [];
    for (let y = first; y <= last; y++) {
      const mine = sales.filter((s) =>
        (ymdOf(s.sale_date) as string).startsWith(`${y}-`),
      );
      const active = mine.filter((s) => s.status === 'active');
      const booked = active.reduce((n, s) => n + num(s.amount), 0);
      const collected = active.reduce(
        (n, s) => n + s.payments.reduce((m, p) => m + num(p.amount), 0),
        0,
      );
      const prev = rows[rows.length - 1];
      rows.push({
        year: String(y),
        sales_count: active.length,
        booked: money(booked),
        collected: money(collected),
        outstanding: money(booked - collected),
        growth_pct:
          prev && (prev.booked as number) > 0
            ? r2(
                ((booked - (prev.booked as number)) / (prev.booked as number)) *
                  100,
              )
            : null,
        avg_sale: active.length ? money(booked / active.length) : null,
      });
    }
    return {
      report: 'yearly-sales',
      title: `Yearly sales report — ${first} to ${last}`,
      subtitle: `growth % compares booked sales with the previous year${c.q.branch_id ? ` · branch #${c.q.branch_id}` : ''}`,
      columns: [
        { key: 'year', label: 'Year' },
        { key: 'sales_count', label: 'Sales', numeric: true },
        { key: 'booked', label: 'Booked', numeric: true },
        { key: 'collected', label: 'Collected', numeric: true },
        { key: 'outstanding', label: 'Outstanding', numeric: true },
        { key: 'growth_pct', label: 'Growth %', numeric: true },
        { key: 'avg_sale', label: 'Avg sale', numeric: true },
      ],
      rows,
    };
  }

  private async branchSales(c: Ctx): Promise<ReportTable> {
    const inst = c.actor.institute_id;
    const r = spanRange(c.from, c.to, c.tz);
    const [branches, sales, leads, people, targets] = await Promise.all([
      this.prisma.crmBranch.findMany({
        // a caller kept to a branch only sees their branch's row
        where: { institute_id: inst, ...(!c.vis.all && c.vis.branchIds ? { branch_id: { in: c.vis.branchIds } } : {}) },
        orderBy: { name: 'asc' },
      }),
      this.prisma.crmSale.findMany({
        where: {
          institute_id: inst,
          status: 'active',
          sale_date: { gte: dateOnly(c.from), lte: dateOnly(c.to) },
          ...(c.users ? { user_id: { in: c.users } } : {}),
        },
        select: {
          branch_id: true,
          amount: true,
          payments: { select: { amount: true } },
        },
        take: MAX_ROWS,
      }),
      this.prisma.crmLead.findMany({
        where: {
          institute_id: inst,
          OR: [
            { created_at: { gte: r.start, lt: r.end } },
            { converted_at: { gte: r.start, lt: r.end } },
          ],
          ...(c.users ? { assigned_to: { in: c.users } } : {}),
        },
        select: { branch_id: true, created_at: true, converted_at: true },
        take: MAX_ROWS,
      }),
      this.prisma.crmSalesperson.findMany({
        where: { institute_id: inst, is_active: true },
      }),
      this.prisma.crmTarget.findMany({
        where: {
          institute_id: inst,
          period: 'month',
          year: {
            in: [...new Set(monthsBetween(c.from, c.to).map((m) => m.year))],
          },
        },
      }),
    ]);
    const months = new Set(
      monthsBetween(c.from, c.to).map((m) => `${m.year}-${m.month}`),
    );
    const branchOf = new Map(people.map((p) => [p.eddva_user_id, p.branch_id]));
    const list: Array<{ id: number | null; name: string }> = [
      ...branches.map((b) => ({
        id: b.branch_id,
        name: b.name,
      })),
      { id: null, name: '(no branch)' },
    ];
    const rows = list
      .filter((b) => !c.q.branch_id || b.id === c.q.branch_id)
      .map((b): Record<string, Cell> => {
        const s = sales.filter((x) => x.branch_id === b.id);
        const booked = s.reduce((n, x) => n + num(x.amount), 0);
        const collected = s.reduce(
          (n, x) => n + x.payments.reduce((m, p) => m + num(p.amount), 0),
          0,
        );
        const created = leads.filter(
          (l) =>
            l.branch_id === b.id &&
            l.created_at >= r.start &&
            l.created_at < r.end,
        ).length;
        const converted = leads.filter(
          (l) =>
            l.branch_id === b.id &&
            l.converted_at &&
            l.converted_at >= r.start &&
            l.converted_at < r.end,
        ).length;
        const target = targets
          .filter(
            (t) =>
              branchOf.get(t.user_id) === b.id &&
              months.has(`${t.year}-${t.month}`),
          )
          .reduce((n, t) => n + num(t.revenue_target), 0);
        return {
          branch: b.name,
          salespeople: people.filter((p) => p.branch_id === b.id).length,
          leads_created: created,
          converted,
          conversion_rate: pct(rate(converted, created)),
          sales_count: s.length,
          booked: money(booked),
          collected: money(collected),
          outstanding: money(booked - collected),
          revenue_target: money(target),
          achievement_pct: pct(achievementPct(booked, target)),
        };
      })
      .filter(
        (x) =>
          x.branch !== '(no branch)' ||
          (x.sales_count as number) + (x.leads_created as number) > 0,
      );
    const t = this.total(
      'Total',
      rows,
      [
        'salespeople',
        'leads_created',
        'converted',
        'sales_count',
        'booked',
        'collected',
        'outstanding',
        'revenue_target',
      ],
      'branch',
    );
    t.conversion_rate = pct(
      rate(t.converted as number, t.leads_created as number),
    );
    t.achievement_pct = pct(
      achievementPct(t.booked as number, t.revenue_target as number),
    );
    rows.push(t);
    return {
      report: 'branch-sales',
      title: 'Branch-wise sales report',
      subtitle: this.sub(
        c,
        'target = sum of the monthly revenue targets of the branch’s salespeople',
      ),
      columns: [
        { key: 'branch', label: 'Branch' },
        { key: 'salespeople', label: 'Salespeople', numeric: true },
        { key: 'leads_created', label: 'New leads', numeric: true },
        { key: 'converted', label: 'Converted', numeric: true },
        { key: 'conversion_rate', label: 'Conversion %', numeric: true },
        { key: 'sales_count', label: 'Sales', numeric: true },
        { key: 'booked', label: 'Booked', numeric: true },
        { key: 'collected', label: 'Collected', numeric: true },
        { key: 'outstanding', label: 'Outstanding', numeric: true },
        { key: 'revenue_target', label: 'Target', numeric: true },
        { key: 'achievement_pct', label: 'Achievement %', numeric: true },
      ],
      rows,
    };
  }

  private async commissionStatement(c: Ctx): Promise<ReportTable> {
    const year = c.q.year ?? Number(c.today.slice(0, 4));
    const month = c.q.month ?? Number(c.today.slice(5, 7));
    const rows = await this.prisma.crmCommission.findMany({
      where: {
        institute_id: c.actor.institute_id,
        year,
        month,
        ...(c.users ? { user_id: { in: c.users } } : {}),
      },
      orderBy: { user_name: 'asc' },
    });
    const out = rows.map((x): Record<string, Cell> => ({
      salesperson: x.user_name,
      plan: x.plan_name ?? '',
      sales: money(num(x.sales_amount)),
      target: money(num(x.target_amount)),
      achievement_pct:
        x.achievement_pct === null ? null : num(x.achievement_pct),
      commission: money(num(x.commission_amount)),
      bonus: money(num(x.bonus_amount)),
      total: money(num(x.total_amount)),
      status: x.status,
    }));
    out.push(
      this.total(
        'Total',
        out,
        ['sales', 'target', 'commission', 'bonus', 'total'],
        'salesperson',
      ),
    );
    return {
      report: 'commission-statement',
      title: `Commission statement — ${MONTH_NAMES[month - 1]} ${year}`,
      subtitle:
        rows.length === 0
          ? 'No statements yet — calculate the month under Commissions'
          : 'calculated from active sales credited in the month',
      columns: [
        { key: 'salesperson', label: 'Salesperson' },
        { key: 'plan', label: 'Plan' },
        { key: 'sales', label: 'Sales', numeric: true },
        { key: 'target', label: 'Target', numeric: true },
        { key: 'achievement_pct', label: 'Achievement %', numeric: true },
        { key: 'commission', label: 'Commission', numeric: true },
        { key: 'bonus', label: 'Bonus', numeric: true },
        { key: 'total', label: 'Total payable', numeric: true },
        { key: 'status', label: 'Status' },
      ],
      rows: rows.length ? out : [],
    };
  }

  private async revenueTracking(c: Ctx): Promise<ReportTable> {
    const sales = await this.prisma.crmSale.findMany({
      where: {
        institute_id: c.actor.institute_id,
        sale_date: { gte: dateOnly(c.from), lte: dateOnly(c.to) },
        ...(c.users ? { user_id: { in: c.users } } : {}),
        ...(c.q.branch_id ? { branch_id: c.q.branch_id } : {}),
      },
      include: {
        customer: { select: { name: true } },
        branch: { select: { name: true } },
        payments: { select: { amount: true } },
      },
      orderBy: [{ sale_date: 'desc' }, { sale_id: 'desc' }],
      take: 5000,
    });
    const rows = sales.map((s): Record<string, Cell> => {
      const paid = s.payments.reduce((n, p) => n + num(p.amount), 0);
      const active = s.status === 'active';
      return {
        sale_no: s.sale_no,
        date: ymdOf(s.sale_date),
        customer: s.customer.name,
        salesperson: s.user_name,
        branch: s.branch?.name ?? '',
        amount: money(num(s.amount)),
        paid: money(paid),
        outstanding: active ? money(num(s.amount) - paid) : 0,
        status: active
          ? paid >= num(s.amount)
            ? 'paid'
            : paid > 0
              ? 'part paid'
              : 'unpaid'
          : 'cancelled',
      };
    });
    const live = rows.filter((r) => r.status !== 'cancelled');
    rows.push(
      this.total(
        'Total (excluding cancelled)',
        live,
        ['amount', 'paid', 'outstanding'],
        'sale_no',
      ),
    );
    return {
      report: 'revenue-tracking',
      title: 'Revenue tracking',
      subtitle: this.sub(c),
      columns: [
        { key: 'sale_no', label: 'Sale' },
        { key: 'date', label: 'Date' },
        { key: 'customer', label: 'Customer' },
        { key: 'salesperson', label: 'Salesperson' },
        { key: 'branch', label: 'Branch' },
        { key: 'amount', label: 'Amount', numeric: true },
        { key: 'paid', label: 'Received', numeric: true },
        { key: 'outstanding', label: 'Outstanding', numeric: true },
        { key: 'status', label: 'Status' },
      ],
      rows,
    };
  }

  private async customerInteractions(c: Ctx): Promise<ReportTable> {
    const inst = c.actor.institute_id;
    const r = spanRange(c.from, c.to, c.tz);
    const leadIds = c.q.lead_id
      ? [c.q.lead_id]
      : c.q.customer_id
        ? (
            await this.prisma.crmLead.findMany({
              where: { institute_id: inst, customer_id: c.q.customer_id },
              select: { lead_id: true },
            })
          ).map((l) => l.lead_id)
        : null;
    const leadScope = leadIds
      ? { lead_id: { in: leadIds } }
      : c.users
        ? { OR: [{ user_id: { in: c.users } }] }
        : {};
    const acts = await this.prisma.crmActivity.findMany({
      where: {
        institute_id: inst,
        occurred_at: { gte: r.start, lt: r.end },
        ...(leadIds
          ? { lead_id: { in: leadIds } }
          : c.users
            ? { user_id: { in: c.users } }
            : {}),
      },
      include: {
        lead: { select: { lead_no: true, name: true } },
        customer: { select: { name: true } },
      },
      orderBy: { occurred_at: 'desc' },
      take: 3000,
    });
    void leadScope;
    return {
      report: 'customer-interactions',
      title: 'Customer interaction history',
      subtitle: this.sub(
        c,
        c.q.customer_id
          ? `customer #${c.q.customer_id}`
          : c.q.lead_id
            ? `lead #${c.q.lead_id}`
            : 'all customers and leads',
      ),
      columns: [
        { key: 'when', label: 'When (UTC)' },
        { key: 'type', label: 'Type' },
        { key: 'who', label: 'Lead / customer' },
        { key: 'by', label: 'By' },
        { key: 'subject', label: 'Subject' },
        { key: 'outcome', label: 'Outcome' },
        { key: 'minutes', label: 'Minutes', numeric: true },
        { key: 'notes', label: 'Notes' },
      ],
      rows: acts.map((a) => ({
        when: a.occurred_at.toISOString().slice(0, 16).replace('T', ' '),
        type: a.type,
        who: a.lead
          ? `${a.lead.name} (${a.lead.lead_no})`
          : (a.customer?.name ?? ''),
        by: a.user_name,
        subject: a.subject,
        outcome: a.outcome ?? '',
        minutes: a.duration_minutes,
        notes: a.notes ?? '',
      })),
    };
  }

  private async staleLeads(c: Ctx): Promise<ReportTable> {
    const inst = c.actor.institute_id;
    const days = c.q.days ?? c.settings.stale_lead_days;
    const cutoff = new Date(Date.now() - days * 86400000);
    const leads = await this.prisma.crmLead.findMany({
      where: {
        institute_id: inst,
        archived_at: null,
        status: { in: ['open', 'on_hold'] },
        OR: [
          { last_activity_at: { lt: cutoff } },
          { last_activity_at: null, created_at: { lt: cutoff } },
        ],
        ...(c.q.branch_id ? { branch_id: c.q.branch_id } : {}),
        ...(c.users
          ? {
              AND: [
                {
                  OR: [
                    { assigned_to: { in: c.users } },
                    { assigned_to: null, created_by: { in: c.users } },
                  ],
                },
              ],
            }
          : {}),
      },
      include: { stage: { select: { name: true } } },
      orderBy: { last_activity_at: { sort: 'asc', nulls: 'first' } },
      take: 5000,
    });
    const names = await this.core.userNames(
      inst,
      leads.map((l) => l.assigned_to),
    );
    const now = Date.now();
    return {
      report: 'stale-leads',
      title: `Stale leads — no activity for ${days}+ days`,
      subtitle: `As of ${c.today}`,
      columns: [
        { key: 'lead_no', label: 'Lead' },
        { key: 'name', label: 'Name' },
        { key: 'owner', label: 'Owner' },
        { key: 'stage', label: 'Stage' },
        { key: 'priority', label: 'Priority' },
        { key: 'last_activity', label: 'Last activity' },
        { key: 'days_idle', label: 'Days idle', numeric: true },
        { key: 'expected_value', label: 'Expected value', numeric: true },
      ],
      rows: leads.map((l) => ({
        lead_no: l.lead_no,
        name: l.name,
        owner: l.assigned_to
          ? (names.get(l.assigned_to) ?? l.assigned_to)
          : '(unassigned)',
        stage: l.stage.name,
        priority: l.priority,
        last_activity: l.last_activity_at
          ? l.last_activity_at.toISOString().slice(0, 10)
          : 'never',
        days_idle: Math.floor(
          (now - (l.last_activity_at ?? l.created_at).getTime()) / 86400000,
        ),
        expected_value: money(num(l.expected_value)),
      })),
    };
  }

  // ── Renderers ─────────────────────────────────────────────────────────────

  async toXlsx(t: ReportTable): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.created = new Date();
    const ws = wb.addWorksheet(
      t.title.slice(0, 28).replace(/[\\/?*[\]:]/g, ' '),
    );
    ws.addRow([t.title]).font = { bold: true, size: 14 };
    ws.addRow([t.subtitle]).font = {
      italic: true,
      color: { argb: 'FF555555' },
    };
    ws.addRow([]);
    const header = ws.addRow(t.columns.map((c) => c.label));
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.eachCell((cell) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF1E3A8A' },
      };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });
    for (const r of t.rows) ws.addRow(t.columns.map((c) => r[c.key] ?? ''));
    t.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      const longest = Math.max(
        c.label.length,
        ...t.rows.map((r) => String(r[c.key] ?? '').length),
      );
      col.width = Math.min(40, Math.max(10, longest + 2));
      if (c.numeric) col.alignment = { horizontal: 'right' };
    });
    ws.views = [{ state: 'frozen', ySplit: 4 }];
    ws.autoFilter = {
      from: { row: 4, column: 1 },
      to: { row: 4, column: t.columns.length },
    };
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  toCsv(t: ReportTable): string {
    const cell = (v: unknown) => {
      const s = str(v);
      // Neutralise spreadsheet formula injection from user-entered text such as names and notes.
      const safe =
        /^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s;
      return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    return [
      t.columns.map((c) => cell(c.label)).join(','),
      ...t.rows.map((r) => t.columns.map((c) => cell(r[c.key])).join(',')),
    ].join('\n');
  }

  toPdf(t: ReportTable): Promise<Buffer> {
    const head = t.columns
      .map((c) => `<th class="${c.numeric ? 'n' : ''}">${esc(c.label)}</th>`)
      .join('');
    const body = t.rows
      .map(
        (r) =>
          `<tr>${t.columns.map((c) => `<td class="${c.numeric ? 'n' : ''}">${esc(r[c.key])}</td>`).join('')}</tr>`,
      )
      .join('');
    const size =
      t.columns.length > 14
        ? 6
        : t.columns.length > 11
          ? 7
          : t.columns.length > 8
            ? 8
            : 9;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      @page{size:A4 landscape;margin:10mm}
      body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:${size}px}
      h1{font-size:15px;margin:0 0 2px}.sub{color:#555;margin:0 0 10px;font-size:10px}
      table{width:100%;border-collapse:collapse}th{background:#1e3a8a;color:#fff;padding:4px 5px;text-align:left}
      td{padding:3px 5px;border-bottom:1px solid #ddd}tr:nth-child(even) td{background:#f6f8fc}.n{text-align:right}
      .foot{margin-top:8px;color:#777;font-size:8px}
    </style></head><body><h1>${esc(t.title)}</h1><p class="sub">${esc(t.subtitle)}</p>
    <table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${t.columns.length}">No data for this selection.</td></tr>`}</tbody></table>
    <p class="foot">Generated ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))} UTC · ${t.rows.length} row(s)</p></body></html>`;
    return this.pdf.generateHtmlPdf(html);
  }
}

interface Ctx {
  actor: CrmPlatformUser;
  q: ReportQueryDto;
  tz: string;
  today: string;
  from: string;
  to: string;
  /** undefined = everyone in the institute. */
  users: string[] | undefined;
  settings: Awaited<ReturnType<CrmCoreService['settings']>>;
  vis: Awaited<ReturnType<CrmCoreService['visibility']>>;
}

export { monthYmdBounds };
