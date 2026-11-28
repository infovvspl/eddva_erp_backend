import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import { PrismaService } from '../../../prisma/prisma.service';
import { PdfService } from '../../../pdf/pdf.service';
import { chargeBalanceCte } from '../common/fee-balance.sql';
import { feeToday, isoDate, parseDateOnly } from '../common/fee-dates.util';
import { escapeHtml } from '../common/fee-html.util';
import { FeeReportQueryDto } from '../dto/ledger.dto';

export const FEE_REPORT_KEYS = [
  'summary',
  'student-wise',
  'class-wise',
  'branch-wise',
  'category-wise',
  'daily-collection',
  'monthly-collection',
  'defaulters',
  'overdue',
  'concessions',
  'refunds',
  'late-fees',
] as const;
export type FeeReportKey = (typeof FEE_REPORT_KEYS)[number];

export interface ReportColumn {
  key: string;
  label: string;
  numeric?: boolean;
  /** shown in the totals row */
  sum?: boolean;
}
type Cell = string | number | null;
export interface ReportTable {
  key: FeeReportKey;
  title: string;
  subtitle: string;
  columns: ReportColumn[];
  rows: Array<Record<string, Cell>>;
  totals: Record<string, Cell> | null;
}

const money = (key: string, label: string): ReportColumn => ({ key, label, numeric: true, sum: true });
const MODE_COLUMNS = [
  { key: 'cash', label: 'Cash' },
  { key: 'upi', label: 'UPI' },
  { key: 'card', label: 'Cards' },
  { key: 'net_banking', label: 'Net banking' },
  { key: 'other', label: 'Other' },
];

@Injectable()
export class FeeReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pdf: PdfService,
  ) {}

  // ── Shared SQL pieces ─────────────────────────────────────────────────────

  /** Charge-level filters (alias `cb`/`app`/`prog`). */
  private chargeFilters(q: FeeReportQueryDto): Prisma.Sql {
    return Prisma.join(
      [
        q.session_id ? Prisma.sql`AND cb.session_id = ${q.session_id}` : Prisma.empty,
        q.program_id ? Prisma.sql`AND app.program_id = ${q.program_id}` : Prisma.empty,
        q.branch_id ? Prisma.sql`AND prog.branch_id = ${q.branch_id}` : Prisma.empty,
        q.category_id ? Prisma.sql`AND cb.category_id = ${q.category_id}` : Prisma.empty,
        q.confirmation_id ? Prisma.sql`AND cb.confirmation_id = ${q.confirmation_id}` : Prisma.empty,
      ],
      ' ',
    );
  }

  private chargeFrom(): Prisma.Sql {
    return Prisma.sql`
      FROM cb
      JOIN admission_confirmations conf ON conf.confirmation_id = cb.confirmation_id AND conf.status = 'confirmed'
      JOIN admission_applications app ON app.application_id = conf.application_id
      JOIN admission_applicants ap ON ap.applicant_id = app.applicant_id
      JOIN admission_programs prog ON prog.program_id = app.program_id
      LEFT JOIN admission_branches br ON br.branch_id = prog.branch_id
      JOIN student_fee_categories cat ON cat.category_id = cb.category_id`;
  }

  /** Payment-level filters (alias `p`/`app`/`prog`). */
  private paymentFilters(q: FeeReportQueryDto, from: Date, to: Date): Prisma.Sql {
    return Prisma.join(
      [
        Prisma.sql`AND p.payment_date >= ${from}::date AND p.payment_date <= ${to}::date`,
        q.program_id ? Prisma.sql`AND app.program_id = ${q.program_id}` : Prisma.empty,
        q.branch_id ? Prisma.sql`AND prog.branch_id = ${q.branch_id}` : Prisma.empty,
        q.confirmation_id ? Prisma.sql`AND p.confirmation_id = ${q.confirmation_id}` : Prisma.empty,
        q.mode ? Prisma.sql`AND p.mode = ${q.mode}::"StudentFeePayMode"` : Prisma.empty,
      ],
      ' ',
    );
  }

  private paymentFrom(): Prisma.Sql {
    return Prisma.sql`
      FROM student_fee_payments p
      JOIN admission_confirmations conf ON conf.confirmation_id = p.confirmation_id
      JOIN admission_applications app ON app.application_id = conf.application_id
      JOIN admission_applicants ap ON ap.applicant_id = app.applicant_id
      JOIN admission_programs prog ON prog.program_id = app.program_id
      LEFT JOIN admission_branches br ON br.branch_id = prog.branch_id`;
  }

  private range(q: FeeReportQueryDto): { from: Date; to: Date } {
    const to = q.to ? parseDateOnly(q.to) : feeToday();
    const from = q.from ? parseDateOnly(q.from) : new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 1));
    if (from.getTime() > to.getTime()) throw new BadRequestException('from must not be after to');
    if ((to.getTime() - from.getTime()) / 86400000 > 800) throw new BadRequestException('Choose a range of at most about two years.');
    return { from, to };
  }

  private async run<T>(sql: Prisma.Sql): Promise<T[]> {
    return this.prisma.$queryRaw<T[]>(sql);
  }

  private finish(key: FeeReportKey, title: string, subtitle: string, columns: ReportColumn[], rows: Array<Record<string, Cell>>): ReportTable {
    const sums = columns.filter((c) => c.sum);
    const totals =
      rows.length > 0 && sums.length > 0
        ? Object.fromEntries([
            [columns[0].key, 'Total'],
            ...sums.map((c) => [c.key, Math.round(rows.reduce((s, r) => s + Number(r[c.key] ?? 0), 0) * 100) / 100]),
          ])
        : null;
    return { key, title, subtitle, columns, rows, totals };
  }

  // ── Report builder ────────────────────────────────────────────────────────

  async build(instituteId: string, report: string, q: FeeReportQueryDto): Promise<ReportTable> {
    if (!(FEE_REPORT_KEYS as readonly string[]).includes(report)) {
      throw new BadRequestException(`Unknown report "${report}". Available: ${FEE_REPORT_KEYS.join(', ')}`);
    }
    const asOf = q.as_of ? parseDateOnly(q.as_of) : feeToday();
    const cte = chargeBalanceCte(instituteId);
    const filters = this.chargeFilters(q);
    const overdue = Prisma.sql`COALESCE(SUM(CASE WHEN cb.due > 0 AND cb.due_date < ${asOf}::date THEN cb.due ELSE 0 END), 0)`;
    const key = report as FeeReportKey;
    const dues = `Dues as of ${isoDate(asOf)}`;

    switch (key) {
      case 'summary': {
        const rows = await this.run<Record<string, Cell>>(Prisma.sql`
          WITH ${cte}
          SELECT sess.name AS academic_year,
                 COUNT(DISTINCT cb.confirmation_id)::int AS students,
                 COALESCE(SUM(cb.amount), 0)::float8 AS demand,
                 COALESCE(SUM(cb.discounts), 0)::float8 AS concessions,
                 COALESCE(SUM(cb.late_fee), 0)::float8 AS late_fees,
                 COALESCE(SUM(cb.manual_adj), 0)::float8 AS other_adjustments,
                 COALESCE(SUM(cb.payable), 0)::float8 AS payable,
                 COALESCE(SUM(cb.paid), 0)::float8 AS collected,
                 COALESCE(SUM(cb.due), 0)::float8 AS pending,
                 ${overdue}::float8 AS overdue
          ${this.chargeFrom()}
          JOIN admission_academic_sessions sess ON sess.session_id = cb.session_id
          WHERE 1 = 1 ${filters}
          GROUP BY sess.session_id, sess.name ORDER BY sess.start_date DESC`);
        return this.finish(key, 'Fee summary', dues, [
          { key: 'academic_year', label: 'Academic year' },
          { key: 'students', label: 'Students', numeric: true },
          money('demand', 'Fee demand'),
          money('concessions', 'Concessions & scholarships'),
          money('late_fees', 'Late fees'),
          money('other_adjustments', 'Other adjustments'),
          money('payable', 'Total payable'),
          money('collected', 'Collected'),
          money('pending', 'Pending'),
          money('overdue', 'Overdue'),
        ], rows);
      }

      case 'student-wise': {
        const rows = await this.run<Record<string, Cell>>(Prisma.sql`
          WITH ${cte}
          SELECT conf.enrollment_number, ap.name AS student, prog.name AS class, br.name AS branch,
                 COALESCE(SUM(cb.payable), 0)::float8 AS payable,
                 COALESCE(SUM(cb.paid), 0)::float8 AS paid,
                 COALESCE(SUM(cb.due), 0)::float8 AS pending,
                 ${overdue}::float8 AS overdue,
                 CASE WHEN SUM(cb.payable) > 0 THEN ROUND(SUM(cb.paid) / SUM(cb.payable) * 100, 1) ELSE NULL END::float8 AS collected_pct
          ${this.chargeFrom()}
          WHERE 1 = 1 ${filters}
          GROUP BY conf.confirmation_id, ap.applicant_id, prog.program_id, br.branch_id
          ORDER BY ap.name, conf.confirmation_id`);
        return this.finish(key, 'Student-wise fee report', dues, [
          { key: 'enrollment_number', label: 'Enrollment' },
          { key: 'student', label: 'Student' },
          { key: 'class', label: 'Class' },
          { key: 'branch', label: 'Branch' },
          money('payable', 'Payable'),
          money('paid', 'Paid'),
          money('pending', 'Pending'),
          money('overdue', 'Overdue'),
          { key: 'collected_pct', label: 'Collected %', numeric: true },
        ], rows);
      }

      case 'class-wise':
      case 'branch-wise': {
        const byBranch = key === 'branch-wise';
        const rows = await this.run<Record<string, Cell>>(Prisma.sql`
          WITH ${cte}
          SELECT ${byBranch ? Prisma.sql`COALESCE(br.name, 'No branch') AS branch` : Prisma.sql`prog.name AS class, COALESCE(br.name, '—') AS branch`},
                 COUNT(DISTINCT cb.confirmation_id)::int AS students,
                 COALESCE(SUM(cb.payable), 0)::float8 AS payable,
                 COALESCE(SUM(cb.paid), 0)::float8 AS collected,
                 COALESCE(SUM(cb.due), 0)::float8 AS pending,
                 ${overdue}::float8 AS overdue,
                 CASE WHEN SUM(cb.payable) > 0 THEN ROUND(SUM(cb.paid) / SUM(cb.payable) * 100, 1) ELSE NULL END::float8 AS collected_pct
          ${this.chargeFrom()}
          WHERE 1 = 1 ${filters}
          GROUP BY ${byBranch ? Prisma.sql`br.branch_id, br.name` : Prisma.sql`prog.program_id, prog.name, br.name`}
          ORDER BY ${byBranch ? Prisma.sql`COALESCE(br.name, 'zzz')` : Prisma.sql`prog.name`}`);
        const cols: ReportColumn[] = byBranch
          ? [{ key: 'branch', label: 'Branch' }]
          : [{ key: 'class', label: 'Class' }, { key: 'branch', label: 'Branch' }];
        return this.finish(key, byBranch ? 'Branch-wise collection report' : 'Class-wise collection report', dues, [
          ...cols,
          { key: 'students', label: 'Students', numeric: true },
          money('payable', 'Payable'),
          money('collected', 'Collected'),
          money('pending', 'Pending'),
          money('overdue', 'Overdue'),
          { key: 'collected_pct', label: 'Collected %', numeric: true },
        ], rows);
      }

      case 'category-wise': {
        const rows = await this.run<Record<string, Cell>>(Prisma.sql`
          WITH ${cte}
          SELECT cat.name AS category, cat.type::text AS type,
                 COUNT(DISTINCT cb.confirmation_id)::int AS students,
                 COALESCE(SUM(cb.payable), 0)::float8 AS payable,
                 COALESCE(SUM(cb.paid), 0)::float8 AS collected,
                 COALESCE(SUM(cb.due), 0)::float8 AS pending,
                 ${overdue}::float8 AS overdue
          ${this.chargeFrom()}
          WHERE 1 = 1 ${filters}
          GROUP BY cat.category_id, cat.name, cat.type ORDER BY cat.type, cat.name`);
        return this.finish(key, 'Fee category-wise report', dues, [
          { key: 'category', label: 'Fee category' },
          { key: 'type', label: 'Type' },
          { key: 'students', label: 'Students', numeric: true },
          money('payable', 'Payable'),
          money('collected', 'Collected'),
          money('pending', 'Pending'),
          money('overdue', 'Overdue'),
        ], rows);
      }

      case 'defaulters': {
        const rows = await this.run<Record<string, Cell>>(Prisma.sql`
          WITH ${cte}
          SELECT conf.enrollment_number, ap.name AS student, prog.name AS class, br.name AS branch,
                 ap.guardian_name, ap.guardian_contact,
                 COUNT(*) FILTER (WHERE cb.due > 0 AND cb.due_date < ${asOf}::date)::int AS overdue_charges,
                 ${overdue}::float8 AS overdue,
                 TO_CHAR(MIN(cb.due_date) FILTER (WHERE cb.due > 0 AND cb.due_date < ${asOf}::date), 'YYYY-MM-DD') AS oldest_due_date,
                 (${asOf}::date - MIN(cb.due_date) FILTER (WHERE cb.due > 0 AND cb.due_date < ${asOf}::date))::int AS days_overdue
          ${this.chargeFrom()}
          WHERE 1 = 1 ${filters}
          GROUP BY conf.confirmation_id, ap.applicant_id, prog.program_id, br.branch_id
          HAVING ${overdue} > 0
          ORDER BY ${overdue} DESC, ap.name`);
        return this.finish(key, 'Fee defaulters', dues, [
          { key: 'enrollment_number', label: 'Enrollment' },
          { key: 'student', label: 'Student' },
          { key: 'class', label: 'Class' },
          { key: 'branch', label: 'Branch' },
          { key: 'guardian_name', label: 'Guardian' },
          { key: 'guardian_contact', label: 'Contact' },
          { key: 'overdue_charges', label: 'Overdue items', numeric: true },
          money('overdue', 'Overdue amount'),
          { key: 'oldest_due_date', label: 'Oldest due date' },
          { key: 'days_overdue', label: 'Days overdue', numeric: true },
        ], rows);
      }

      case 'overdue': {
        const rows = await this.run<Record<string, Cell>>(Prisma.sql`
          WITH ${cte}
          SELECT conf.enrollment_number, ap.name AS student, prog.name AS class, cb.label AS fee,
                 TO_CHAR(cb.due_date, 'YYYY-MM-DD') AS due_date,
                 (${asOf}::date - cb.due_date)::int AS days_overdue,
                 cb.payable::float8 AS payable, cb.paid::float8 AS paid, cb.due::float8 AS overdue
          ${this.chargeFrom()}
          WHERE cb.due > 0 AND cb.due_date < ${asOf}::date ${filters}
          ORDER BY cb.due_date, ap.name`);
        return this.finish(key, 'Overdue fees', dues, [
          { key: 'enrollment_number', label: 'Enrollment' },
          { key: 'student', label: 'Student' },
          { key: 'class', label: 'Class' },
          { key: 'fee', label: 'Fee' },
          { key: 'due_date', label: 'Due date' },
          { key: 'days_overdue', label: 'Days overdue', numeric: true },
          money('payable', 'Payable'),
          money('paid', 'Paid'),
          money('overdue', 'Overdue'),
        ], rows);
      }

      case 'late-fees': {
        const rows = await this.run<Record<string, Cell>>(Prisma.sql`
          WITH ${cte}
          SELECT conf.enrollment_number, ap.name AS student, prog.name AS class, cb.label AS fee,
                 TO_CHAR(cb.due_date, 'YYYY-MM-DD') AS due_date, a.amount::float8 AS late_fee,
                 cb.paid::float8 AS paid, cb.due::float8 AS pending
          ${this.chargeFrom()}
          JOIN student_fee_adjustments a ON a.charge_id = cb.charge_id AND a.type = 'late_fee' AND a.voided_at IS NULL
          WHERE 1 = 1 ${filters}
          ORDER BY a.amount DESC, ap.name`);
        return this.finish(key, 'Late fees charged', 'Late fees currently on open charges', [
          { key: 'enrollment_number', label: 'Enrollment' },
          { key: 'student', label: 'Student' },
          { key: 'class', label: 'Class' },
          { key: 'fee', label: 'Fee' },
          { key: 'due_date', label: 'Due date' },
          money('late_fee', 'Late fee'),
          money('paid', 'Paid'),
          money('pending', 'Pending'),
        ], rows);
      }

      case 'daily-collection':
      case 'monthly-collection': {
        const { from, to } = this.range(q);
        const monthly = key === 'monthly-collection';
        const bucket = monthly ? Prisma.sql`TO_CHAR(p.payment_date, 'YYYY-MM')` : Prisma.sql`TO_CHAR(p.payment_date, 'YYYY-MM-DD')`;
        const pf = this.paymentFilters(q, from, to);
        const rows = await this.run<Record<string, Cell>>(Prisma.sql`
          SELECT ${bucket} AS period,
                 COUNT(*)::int AS receipts,
                 COALESCE(SUM(p.amount) FILTER (WHERE p.mode = 'cash'), 0)::float8 AS cash,
                 COALESCE(SUM(p.amount) FILTER (WHERE p.mode = 'upi'), 0)::float8 AS upi,
                 COALESCE(SUM(p.amount) FILTER (WHERE p.mode IN ('credit_card', 'debit_card')), 0)::float8 AS card,
                 COALESCE(SUM(p.amount) FILTER (WHERE p.mode = 'net_banking'), 0)::float8 AS net_banking,
                 COALESCE(SUM(p.amount) FILTER (WHERE p.mode NOT IN ('cash', 'upi', 'credit_card', 'debit_card', 'net_banking')), 0)::float8 AS other,
                 COALESCE(SUM(p.amount) FILTER (WHERE p.channel = 'online'), 0)::float8 AS online,
                 COALESCE(SUM(p.amount), 0)::float8 AS total
          ${this.paymentFrom()}
          WHERE p.institute_id = ${instituteId} AND app.deleted_at IS NULL ${pf}
          GROUP BY 1 ORDER BY 1`);
        const refunds = await this.run<{ period: string; refunded: number }>(Prisma.sql`
          SELECT ${monthly ? Prisma.sql`TO_CHAR(r.decided_at, 'YYYY-MM')` : Prisma.sql`TO_CHAR(r.decided_at, 'YYYY-MM-DD')`} AS period, SUM(r.amount)::float8 AS refunded
          FROM student_fee_refunds r
          JOIN admission_confirmations conf ON conf.confirmation_id = r.confirmation_id
          JOIN admission_applications app ON app.application_id = conf.application_id
          JOIN admission_programs prog ON prog.program_id = app.program_id
          WHERE r.institute_id = ${instituteId} AND r.status = 'processed'
            AND r.decided_at >= ${from}::date AND r.decided_at < (${to}::date + 1)
            ${q.program_id ? Prisma.sql`AND app.program_id = ${q.program_id}` : Prisma.empty}
            ${q.branch_id ? Prisma.sql`AND prog.branch_id = ${q.branch_id}` : Prisma.empty}
          GROUP BY 1`);
        const refundBy = new Map(refunds.map((r) => [r.period, Number(r.refunded)]));
        const merged = new Map<string, Record<string, Cell>>(rows.map((r) => [String(r.period), { ...r, refunded: refundBy.get(String(r.period)) ?? 0 }]));
        for (const [period, refunded] of refundBy) {
          if (!merged.has(period)) merged.set(period, { period, receipts: 0, cash: 0, upi: 0, card: 0, net_banking: 0, other: 0, online: 0, total: 0, refunded });
        }
        const all = [...merged.values()]
          .sort((a, b) => String(a.period).localeCompare(String(b.period)))
          .map((r) => ({ ...r, net: Math.round((Number(r.total) - Number(r.refunded)) * 100) / 100 }));
        return this.finish(
          key,
          monthly ? 'Monthly collection report' : 'Daily collection report',
          `${isoDate(from)} to ${isoDate(to)}`,
          [
            { key: 'period', label: monthly ? 'Month' : 'Date' },
            { key: 'receipts', label: 'Receipts', numeric: true, sum: true },
            ...MODE_COLUMNS.map((m) => money(m.key, m.label)),
            money('total', 'Collected'),
            money('refunded', 'Refunded'),
            money('net', 'Net'),
            money('online', 'of which online'),
          ],
          all,
        );
      }

      case 'concessions': {
        const rows = await this.run<Record<string, Cell>>(Prisma.sql`
          SELECT con.kind::text AS kind, con.name, conf.enrollment_number, ap.name AS student, prog.name AS class,
                 sess.name AS academic_year, cat.name AS category,
                 CASE WHEN con.mode = 'percent' THEN con.value::text || '%' ELSE '₹' || con.value::text END AS value,
                 con.status::text AS status,
                 COALESCE((SELECT -SUM(a.amount) FROM student_fee_adjustments a WHERE a.concession_id = con.concession_id AND a.voided_at IS NULL), 0)::float8 AS applied,
                 TO_CHAR(con.requested_at, 'YYYY-MM-DD') AS requested_on
          FROM student_fee_concessions con
          JOIN admission_confirmations conf ON conf.confirmation_id = con.confirmation_id
          JOIN admission_applications app ON app.application_id = conf.application_id
          JOIN admission_applicants ap ON ap.applicant_id = app.applicant_id
          JOIN admission_programs prog ON prog.program_id = app.program_id
          JOIN admission_academic_sessions sess ON sess.session_id = con.session_id
          LEFT JOIN student_fee_categories cat ON cat.category_id = con.category_id
          WHERE con.institute_id = ${instituteId}
            ${q.session_id ? Prisma.sql`AND con.session_id = ${q.session_id}` : Prisma.empty}
            ${q.program_id ? Prisma.sql`AND app.program_id = ${q.program_id}` : Prisma.empty}
            ${q.branch_id ? Prisma.sql`AND prog.branch_id = ${q.branch_id}` : Prisma.empty}
            ${q.confirmation_id ? Prisma.sql`AND con.confirmation_id = ${q.confirmation_id}` : Prisma.empty}
          ORDER BY con.concession_id DESC`);
        return this.finish(key, 'Concessions & scholarships', 'All requests and what they have taken off the fees', [
          { key: 'kind', label: 'Kind' },
          { key: 'name', label: 'Name' },
          { key: 'enrollment_number', label: 'Enrollment' },
          { key: 'student', label: 'Student' },
          { key: 'class', label: 'Class' },
          { key: 'academic_year', label: 'Year' },
          { key: 'category', label: 'Category' },
          { key: 'value', label: 'Value' },
          { key: 'status', label: 'Status' },
          money('applied', 'Amount applied'),
          { key: 'requested_on', label: 'Requested' },
        ], rows);
      }

      case 'refunds': {
        const { from, to } = this.range(q);
        const rows = await this.run<Record<string, Cell>>(Prisma.sql`
          SELECT COALESCE(r.refund_number, '—') AS refund_number, TO_CHAR(r.requested_at, 'YYYY-MM-DD') AS requested_on,
                 conf.enrollment_number, ap.name AS student, prog.name AS class,
                 pay.receipt_number, r.mode::text AS mode, r.status::text AS status, r.reason, r.amount::float8 AS amount
          FROM student_fee_refunds r
          JOIN student_fee_payments pay ON pay.payment_id = r.payment_id
          JOIN admission_confirmations conf ON conf.confirmation_id = r.confirmation_id
          JOIN admission_applications app ON app.application_id = conf.application_id
          JOIN admission_applicants ap ON ap.applicant_id = app.applicant_id
          JOIN admission_programs prog ON prog.program_id = app.program_id
          WHERE r.institute_id = ${instituteId}
            AND r.requested_at >= ${from}::date AND r.requested_at < (${to}::date + 1)
            ${q.program_id ? Prisma.sql`AND app.program_id = ${q.program_id}` : Prisma.empty}
            ${q.branch_id ? Prisma.sql`AND prog.branch_id = ${q.branch_id}` : Prisma.empty}
            ${q.confirmation_id ? Prisma.sql`AND r.confirmation_id = ${q.confirmation_id}` : Prisma.empty}
          ORDER BY r.refund_id DESC`);
        return this.finish(key, 'Refunds', `${isoDate(from)} to ${isoDate(to)}`, [
          { key: 'refund_number', label: 'Refund no.' },
          { key: 'requested_on', label: 'Requested' },
          { key: 'enrollment_number', label: 'Enrollment' },
          { key: 'student', label: 'Student' },
          { key: 'class', label: 'Class' },
          { key: 'receipt_number', label: 'Receipt' },
          { key: 'mode', label: 'Mode' },
          { key: 'status', label: 'Status' },
          { key: 'reason', label: 'Reason' },
          money('amount', 'Amount'),
        ], rows);
      }
    }
  }

  // ── Renderers ─────────────────────────────────────────────────────────────

  private displayRows(t: ReportTable) {
    return t.totals ? [...t.rows, t.totals] : t.rows;
  }

  async toXlsx(t: ReportTable): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.created = new Date();
    const ws = wb.addWorksheet(t.title.slice(0, 28).replace(/[\\/?*[\]:]/g, ' '));
    ws.addRow([t.title]).font = { bold: true, size: 14 };
    ws.addRow([t.subtitle]).font = { italic: true, color: { argb: 'FF555555' } };
    ws.addRow([]);
    const header = ws.addRow(t.columns.map((c) => c.label));
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });
    const rows = this.displayRows(t);
    for (const r of rows) ws.addRow(t.columns.map((c) => r[c.key] ?? ''));
    if (t.totals) ws.lastRow!.font = { bold: true };
    t.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      const longest = Math.max(c.label.length, ...rows.map((r) => String(r[c.key] ?? '').length));
      col.width = Math.min(42, Math.max(10, longest + 2));
      if (c.numeric) {
        col.alignment = { horizontal: 'right' };
        if (c.sum) col.numFmt = '#,##0.00';
      }
    });
    ws.views = [{ state: 'frozen', ySplit: 4 }];
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  toCsv(t: ReportTable): string {
    const esc = (v: unknown) => {
      const s = String(v ?? '');
      // Neutralise spreadsheet formula injection from user-entered text such as student names.
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    return [
      t.columns.map((c) => esc(c.label)).join(','),
      ...this.displayRows(t).map((r) => t.columns.map((c) => esc(r[c.key])).join(',')),
    ].join('\n');
  }

  toPdf(t: ReportTable): Promise<Buffer> {
    const head = t.columns.map((c) => `<th class="${c.numeric ? 'n' : ''}">${escapeHtml(c.label)}</th>`).join('');
    const body = this.displayRows(t)
      .map((r, i) => {
        const isTotal = t.totals !== null && i === t.rows.length;
        return `<tr class="${isTotal ? 'tot' : ''}">${t.columns.map((c) => `<td class="${c.numeric ? 'n' : ''}">${escapeHtml(r[c.key])}</td>`).join('')}</tr>`;
      })
      .join('');
    const size = t.columns.length > 11 ? 7 : t.columns.length > 8 ? 8 : 9;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:${size}px}
      h1{font-size:15px;margin:0 0 2px}.sub{color:#555;margin:0 0 10px;font-size:10px}
      table{width:100%;border-collapse:collapse}th{background:#1e3a8a;color:#fff;padding:4px 5px;text-align:left}
      td{padding:3px 5px;border-bottom:1px solid #ddd}tr:nth-child(even) td{background:#f6f8fc}.n{text-align:right}.tot td{font-weight:bold;border-top:2px solid #111}
      .foot{margin-top:8px;color:#777;font-size:8px}
    </style></head><body><h1>${escapeHtml(t.title)}</h1><p class="sub">${escapeHtml(t.subtitle)}</p>
    <table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${t.columns.length}">No data for this selection.</td></tr>`}</tbody></table>
    <p class="foot">Generated ${escapeHtml(new Date().toISOString().slice(0, 16).replace('T', ' '))} UTC · ${t.rows.length} row(s)</p></body></html>`;
    return this.pdf.generateHtmlPdf(html);
  }
}
