import { Prisma } from '@prisma/client';

/**
 * CTE fragment (`adj`, `alloc`, `cb`) giving every OPEN charge of an institute
 * its derived position:
 *
 *   payable = demand + non-voided adjustments (concession −, late fee +, …)
 *   paid    = payments − refunds applied to the charge
 *   due     = payable − paid
 *
 * Used as `WITH ${chargeBalanceCte(inst)} SELECT … FROM cb …`. Columns stay
 * `numeric` so sums are exact; callers cast the final figures to float8.
 */
export function chargeBalanceCte(instituteId: string): Prisma.Sql {
  return Prisma.sql`
    adj AS (
      SELECT charge_id, SUM(amount) AS total,
             COALESCE(SUM(amount) FILTER (WHERE type IN ('concession', 'scholarship')), 0) AS discounts,
             COALESCE(SUM(amount) FILTER (WHERE type = 'late_fee'), 0) AS late_fees,
             COALESCE(SUM(amount) FILTER (WHERE type = 'adjustment'), 0) AS manual
      FROM student_fee_adjustments
      WHERE institute_id = ${instituteId} AND voided_at IS NULL
      GROUP BY charge_id
    ),
    alloc AS (
      SELECT charge_id, SUM(amount) AS total
      FROM student_fee_allocations
      WHERE institute_id = ${instituteId}
      GROUP BY charge_id
    ),
    cb AS (
      SELECT c.charge_id, c.confirmation_id, c.session_id, c.category_id, c.installment_no,
             c.label, c.due_date, c.amount, c.late_fee_waived,
             COALESCE(adj.total, 0) AS adjustments,
             -COALESCE(adj.discounts, 0) AS discounts,
             COALESCE(adj.late_fees, 0) AS late_fee,
             COALESCE(adj.manual, 0) AS manual_adj,
             c.amount + COALESCE(adj.total, 0) AS payable,
             COALESCE(alloc.total, 0) AS paid,
             GREATEST(c.amount + COALESCE(adj.total, 0) - COALESCE(alloc.total, 0), 0) AS due
      FROM student_fee_charges c
      LEFT JOIN adj ON adj.charge_id = c.charge_id
      LEFT JOIN alloc ON alloc.charge_id = c.charge_id
      WHERE c.institute_id = ${instituteId} AND c.status = 'open'
    )`;
}

/** A money column of a raw query result: numeric arrives as Decimal-like, float8 as number. */
export function num(value: unknown): number {
  if (value === null || value === undefined) return 0;
  return Number(value.toString());
}
