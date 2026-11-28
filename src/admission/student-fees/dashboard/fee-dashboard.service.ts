import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { chargeBalanceCte, num } from '../common/fee-balance.sql';
import { feeToday, isoDate } from '../common/fee-dates.util';

@Injectable()
export class FeeDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async summary(instituteId: string, sessionId?: number) {
    const today = feeToday();
    const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const trendStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 5, 1));
    const sess = sessionId ? Prisma.sql`AND cb.session_id = ${sessionId}` : Prisma.empty;

    const [totals, collections, modes, trend, pending, withDues] = await Promise.all([
      this.prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
        WITH ${chargeBalanceCte(instituteId)}
        SELECT COUNT(DISTINCT cb.confirmation_id)::int AS students_billed,
               COALESCE(SUM(cb.payable), 0)::float8 AS payable,
               COALESCE(SUM(cb.paid), 0)::float8 AS collected,
               COALESCE(SUM(cb.due), 0)::float8 AS pending,
               COALESCE(SUM(CASE WHEN cb.due > 0 AND cb.due_date < ${today}::date THEN cb.due ELSE 0 END), 0)::float8 AS overdue,
               COALESCE(SUM(cb.discounts), 0)::float8 AS concessions,
               COALESCE(SUM(cb.late_fee), 0)::float8 AS late_fees
        FROM cb
        JOIN admission_confirmations conf ON conf.confirmation_id = cb.confirmation_id AND conf.status = 'confirmed'
        WHERE 1 = 1 ${sess}`),
      this.prisma.$queryRaw<Array<Record<string, unknown>>>(Prisma.sql`
        SELECT COALESCE(SUM(amount) FILTER (WHERE payment_date = ${today}::date), 0)::float8 AS today_amount,
               COUNT(*) FILTER (WHERE payment_date = ${today}::date)::int AS today_receipts,
               COALESCE(SUM(amount) FILTER (WHERE payment_date >= ${monthStart}::date), 0)::float8 AS month_amount,
               COUNT(*) FILTER (WHERE payment_date >= ${monthStart}::date)::int AS month_receipts,
               COALESCE(SUM(amount) FILTER (WHERE payment_date >= ${monthStart}::date AND channel = 'online'), 0)::float8 AS month_online
        FROM student_fee_payments WHERE institute_id = ${instituteId}`),
      this.prisma.$queryRaw<Array<{ mode: string; amount: number }>>(Prisma.sql`
        SELECT mode::text AS mode, SUM(amount)::float8 AS amount
        FROM student_fee_payments
        WHERE institute_id = ${instituteId} AND payment_date >= ${monthStart}::date
        GROUP BY mode ORDER BY SUM(amount) DESC`),
      this.prisma.$queryRaw<Array<{ month: string; amount: number }>>(Prisma.sql`
        SELECT TO_CHAR(payment_date, 'YYYY-MM') AS month, SUM(amount)::float8 AS amount
        FROM student_fee_payments
        WHERE institute_id = ${instituteId} AND payment_date >= ${trendStart}::date
        GROUP BY 1 ORDER BY 1`),
      this.prisma.$queryRaw<Array<{ concessions: number; refunds: number }>>(Prisma.sql`
        SELECT (SELECT COUNT(*) FROM student_fee_concessions WHERE institute_id = ${instituteId} AND status = 'pending')::int AS concessions,
               (SELECT COUNT(*) FROM student_fee_refunds WHERE institute_id = ${instituteId} AND status = 'requested')::int AS refunds`),
      this.prisma.$queryRaw<Array<{ n: number }>>(Prisma.sql`
        WITH ${chargeBalanceCte(instituteId)}
        SELECT COUNT(*)::int AS n FROM (
          SELECT cb.confirmation_id FROM cb
          JOIN admission_confirmations conf ON conf.confirmation_id = cb.confirmation_id AND conf.status = 'confirmed'
          WHERE 1 = 1 ${sess}
          GROUP BY cb.confirmation_id
          HAVING SUM(CASE WHEN cb.due > 0 AND cb.due_date < ${today}::date THEN 1 ELSE 0 END) > 0
        ) t`),
    ]);

    const t = totals[0] ?? {};
    const c = collections[0] ?? {};
    const payable = num(t.payable);
    // Fill the months with no collections so the chart has no gaps.
    const byMonth = new Map(trend.map((r) => [r.month, r.amount]));
    const months: Array<{ month: string; amount: number }> = [];
    for (let i = 0; i < 6; i++) {
      const d = new Date(Date.UTC(trendStart.getUTCFullYear(), trendStart.getUTCMonth() + i, 1));
      const key = isoDate(d).slice(0, 7);
      months.push({ month: key, amount: num(byMonth.get(key)) });
    }
    return {
      as_of: isoDate(today),
      totals: {
        students_billed: num(t.students_billed),
        payable,
        collected: num(t.collected),
        pending: num(t.pending),
        overdue: num(t.overdue),
        concessions: num(t.concessions),
        late_fees: num(t.late_fees),
        collection_percentage: payable > 0 ? Math.round((num(t.collected) / payable) * 1000) / 10 : null,
        students_overdue: withDues[0]?.n ?? 0,
      },
      today: { amount: num(c.today_amount), receipts: num(c.today_receipts) },
      this_month: { amount: num(c.month_amount), receipts: num(c.month_receipts), online: num(c.month_online), by_mode: modes },
      trend: months,
      pending_approvals: { concessions: num(pending[0]?.concessions), refunds: num(pending[0]?.refunds) },
    };
  }
}
