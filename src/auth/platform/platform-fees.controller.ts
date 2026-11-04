import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { InternalKeyGuard } from './internal-key.guard';

const num = (v: unknown) => Number(v ?? 0);
const page = (q: { page?: string; limit?: string }) => {
  const limit = Math.min(50, Math.max(1, parseInt(q.limit ?? '') || 20));
  return { limit, offset: (Math.max(1, parseInt(q.page ?? '') || 1) - 1) * limit };
};

/**
 * What an institute owes and has paid, from the ERP's class-wise fee module, for the platform's institute dashboard.
 * Fees belong to the ERP, so an institute that has the ERP reads its fee figures here and not from the LMS's own fee table.
 *
 * Every student of a class owes every term of that class (fee_structures_classwise); what has been paid is the sum of
 * that student's payments against the term. Not yet paid and due today or later is "pending"; not paid and past its due
 * date is "overdue".
 */
@Controller('internal/platform/institutes/:instituteId/fees')
@UseGuards(InternalKeyGuard)
export class PlatformFeesController {
  constructor(private readonly prisma: PrismaService) {}

  /** One row per student per term, with what was paid against it. */
  private owed(instituteId: string) {
    return Prisma.sql`
      SELECT s.student_id, s.name AS student_name, c.name AS class_name, st.structure_id, st.term_name,
             st.amount::float8 AS amount, st.due_date,
             COALESCE((SELECT SUM(p.amount_paid) FROM fee_payments_classwise p WHERE p.student_id = s.student_id AND p.structure_id = st.structure_id), 0)::float8 AS paid
        FROM fee_students s
        JOIN fee_classes c ON c.class_id = s.class_id
        JOIN fee_structures_classwise st ON st.class_id = s.class_id
       WHERE s.institute_id = ${instituteId} AND s.status = 'active'`;
  }

  @Get('overview')
  async overview(@Param('instituteId') instituteId: string, @Query('days') days?: string) {
    const window = Math.min(90, Math.max(1, parseInt(days ?? '') || 7));
    const owed = this.owed(instituteId);
    const [[sum], followUps, deposits, dues] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        WITH owed AS (${owed})
        SELECT COALESCE(SUM(amount), 0)::float8 AS total,
               COALESCE(SUM(LEAST(paid, amount)), 0)::float8 AS collected,
               COALESCE(SUM(GREATEST(amount - paid, 0)) FILTER (WHERE due_date >= CURRENT_DATE), 0)::float8 AS pending,
               COALESCE(SUM(GREATEST(amount - paid, 0)) FILTER (WHERE due_date < CURRENT_DATE), 0)::float8 AS overdue,
               COUNT(DISTINCT student_id) FILTER (WHERE due_date < CURRENT_DATE AND amount - paid > 0)::int AS overdue_accounts
          FROM owed`,
      this.prisma.$queryRaw<any[]>`
        WITH owed AS (${owed})
        SELECT student_id AS id, student_name, class_name, term_name, (amount - paid)::float8 AS balance, to_char(due_date, 'YYYY-MM-DD') AS due_date
          FROM owed WHERE due_date < CURRENT_DATE AND amount - paid > 0 ORDER BY due_date ASC, student_name LIMIT 5`,
      this.prisma.$queryRaw<any[]>`
        SELECT p.payment_id AS id, s.name AS student_name, c.name AS class_name, st.term_name, p.amount_paid::float8 AS amount_paid, to_char(p.payment_date, 'YYYY-MM-DD') AS paid_date
          FROM fee_payments_classwise p
          JOIN fee_students s ON s.student_id = p.student_id
          JOIN fee_classes c ON c.class_id = s.class_id
          JOIN fee_structures_classwise st ON st.structure_id = p.structure_id
         WHERE p.institute_id = ${instituteId} AND p.payment_date >= CURRENT_DATE - ${window}::int
         ORDER BY p.payment_date DESC, p.payment_id DESC LIMIT 20`,
      this.prisma.$queryRaw<any[]>`
        WITH owed AS (${owed})
        SELECT student_id AS id, student_name, class_name, term_name, amount::float8 AS amount, paid::float8 AS paid,
               to_char(due_date, 'YYYY-MM-DD') AS due_date, (due_date - CURRENT_DATE)::int AS days_left
          FROM owed WHERE amount - paid > 0 AND due_date BETWEEN CURRENT_DATE AND CURRENT_DATE + ${window}::int
         ORDER BY due_date ASC, student_name LIMIT 20`,
    ]);
    const total = num(sum?.total);
    const collected = num(sum?.collected);
    return {
      summary: {
        total, collected, pending: num(sum?.pending), overdue: num(sum?.overdue), overdueAccounts: num(sum?.overdue_accounts),
        collectedPercentage: total > 0 ? Math.round((collected / total) * 100) : 0,
      },
      followUps: followUps.map((r) => ({ id: String(r.id), studentName: r.student_name, className: r.class_name, term: r.term_name, balance: num(r.balance), dueDate: r.due_date })),
      deposits: deposits.map((r) => ({ id: String(r.id), studentName: r.student_name, className: r.class_name, term: r.term_name, amountPaid: num(r.amount_paid), paidDate: r.paid_date })),
      dues: dues.map((r) => ({ id: `${r.id}-${r.term_name}`, studentName: r.student_name, className: r.class_name, term: r.term_name, amount: num(r.amount), paid: num(r.paid), dueDate: r.due_date, daysLeft: num(r.days_left) })),
    };
  }

  /** Every unpaid term, overdue first, a page at a time. `overdue=1` keeps only those past their due date (the fee follow-ups). */
  @Get('pending')
  async pending(@Param('instituteId') instituteId: string, @Query() q: { page?: string; limit?: string; overdue?: string }) {
    const { limit, offset } = page(q);
    // Every unpaid term, or (overdue=1) only those already past their due date.
    const showAll = q.overdue !== '1';
    const owed = this.owed(instituteId);
    const [[count], items] = await Promise.all([
      this.prisma.$queryRaw<any[]>`WITH owed AS (${owed}) SELECT COUNT(*)::int AS total FROM owed WHERE amount - paid > 0 AND (${showAll}::boolean OR due_date < CURRENT_DATE)`,
      this.prisma.$queryRaw<any[]>`
        WITH owed AS (${owed})
        SELECT student_id, structure_id, student_name, class_name, term_name, amount::float8 AS amount, paid::float8 AS paid, to_char(due_date, 'YYYY-MM-DD') AS due_date, (due_date < CURRENT_DATE) AS overdue
          FROM owed WHERE amount - paid > 0 AND (${showAll}::boolean OR due_date < CURRENT_DATE) ORDER BY (due_date < CURRENT_DATE) DESC, due_date ASC, student_name LIMIT ${limit} OFFSET ${offset}`,
    ]);
    return {
      total: num(count?.total),
      items: items.map((r) => ({ id: `${r.student_id}-${r.structure_id}`, studentName: r.student_name, className: r.class_name, term: r.term_name, amount: num(r.amount), amountPaid: num(r.paid), dueDate: r.due_date, overdue: Boolean(r.overdue) })),
    };
  }

  /** One student's fee statement (found by enrollment number): every term of their class with what was paid, and their payments. */
  @Get('student')
  async student(@Param('instituteId') instituteId: string, @Query('enrollment') enrollment?: string) {
    if (!enrollment) return { found: false, terms: [], payments: [], totals: { amount: 0, paid: 0, balance: 0 } };
    const [st] = await this.prisma.$queryRaw<any[]>`
      SELECT s.student_id, s.name, c.name AS class_name, c.academic_year
        FROM fee_students s JOIN fee_classes c ON c.class_id = s.class_id
       WHERE s.institute_id = ${instituteId} AND s.enrollment_number = ${enrollment}`;
    if (!st) return { found: false, terms: [], payments: [], totals: { amount: 0, paid: 0, balance: 0 } };
    const [terms, payments] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        SELECT t.structure_id, t.term_name, t.amount::float8 AS amount, to_char(t.due_date, 'YYYY-MM-DD') AS due_date,
               COALESCE((SELECT SUM(p.amount_paid) FROM fee_payments_classwise p WHERE p.student_id = ${st.student_id} AND p.structure_id = t.structure_id), 0)::float8 AS paid,
               (t.due_date < CURRENT_DATE) AS past_due
          FROM fee_students s JOIN fee_structures_classwise t ON t.class_id = s.class_id
         WHERE s.student_id = ${st.student_id} ORDER BY t.due_date`,
      this.prisma.$queryRaw<any[]>`
        SELECT p.payment_id, t.term_name, p.amount_paid::float8 AS amount_paid, to_char(p.payment_date, 'YYYY-MM-DD') AS payment_date, p.payment_mode, p.receipt_number
          FROM fee_payments_classwise p JOIN fee_structures_classwise t ON t.structure_id = p.structure_id
         WHERE p.student_id = ${st.student_id} ORDER BY p.payment_date DESC, p.payment_id DESC LIMIT 50`,
    ]);
    const rows = terms.map((t) => ({ id: String(t.structure_id), term: t.term_name, amount: num(t.amount), paid: num(t.paid), dueDate: t.due_date, status: num(t.paid) >= num(t.amount) ? 'paid' : t.past_due ? 'overdue' : 'pending' }));
    const amount = rows.reduce((n, r) => n + r.amount, 0);
    const paid = rows.reduce((n, r) => n + Math.min(r.paid, r.amount), 0);
    return {
      found: true, className: st.class_name, academicYear: st.academic_year, terms: rows,
      payments: payments.map((p) => ({ id: String(p.payment_id), term: p.term_name, amount: num(p.amount_paid), date: p.payment_date, mode: p.payment_mode, receipt: p.receipt_number })),
      totals: { amount, paid, balance: Math.max(amount - paid, 0) },
    };
  }
}
