/**
 * Pure fee arithmetic — no database, no clock. All money is handled as integer
 * paise (rupees × 100) so that splits and sums never drift by a fraction of a
 * paisa; services convert at the edges with `toPaise` / `fromPaise`.
 */

export type MoneyLike = number | string | { toString(): string } | null | undefined;

/** Rupees (number, numeric string or Prisma.Decimal) → integer paise. */
export function toPaise(value: MoneyLike): number {
  if (value === null || value === undefined) return 0;
  const n = Number(value.toString());
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100);
}

/** Integer paise → rupees with two decimals, as a number. */
export function fromPaise(paise: number): number {
  return Math.round(paise) / 100;
}

/** Rupees as a fixed two-decimal string — safe to hand to Prisma.Decimal. */
export function rupees(paise: number): string {
  return (Math.round(paise) / 100).toFixed(2);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days from `from` to `to`, comparing calendar dates only (UTC midnight). */
export function daysBetween(from: Date, to: Date): number {
  const a = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  const b = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  return Math.round((b - a) / DAY_MS);
}

/**
 * Splits `totalPaise` by percentages that sum to 100. Each part is rounded
 * down to a paisa and the leftover goes to the last part, so the parts always
 * add up to exactly the total.
 */
export function splitByPercent(totalPaise: number, percents: number[]): number[] {
  if (percents.length === 0) return [];
  const parts = percents.map((p) => Math.floor((totalPaise * p) / 100));
  const assigned = parts.reduce((s, x) => s + x, 0);
  parts[parts.length - 1] += totalPaise - assigned;
  return parts;
}

/** True when the percentages add up to 100 (to the cent). */
export function percentsSumTo100(percents: number[]): boolean {
  return Math.round(percents.reduce((s, p) => s + p, 0) * 100) === 10000;
}

export interface LateFeeRule {
  enabled: boolean;
  type: 'flat' | 'per_day' | 'percent';
  /** rupees for flat / per_day, a percentage for percent */
  value: number;
  graceDays: number;
  /** rupees; null = no limit */
  cap: number | null;
}

/**
 * Late fee of one charge, in paise.
 *   flat     — the value, once, as soon as the grace period is over
 *   per_day  — the value for every day past the grace period
 *   percent  — that % of the charge's net principal, once
 * `basePaise` is the charge's principal after discounts (the late fee itself is
 * never part of the base, so it cannot compound).
 */
export function computeLateFee(rule: LateFeeRule, dueDate: Date, asOf: Date, basePaise: number): number {
  if (!rule.enabled || rule.value <= 0 || basePaise <= 0) return 0;
  const daysLate = daysBetween(dueDate, asOf) - Math.max(0, rule.graceDays);
  if (daysLate <= 0) return 0;
  let fee: number;
  switch (rule.type) {
    case 'flat':
      fee = toPaise(rule.value);
      break;
    case 'per_day':
      fee = toPaise(rule.value) * daysLate;
      break;
    case 'percent':
      fee = Math.round((basePaise * rule.value) / 100);
      break;
    default:
      fee = 0;
  }
  if (rule.cap !== null && rule.cap >= 0) fee = Math.min(fee, toPaise(rule.cap));
  return Math.max(0, fee);
}

export interface DueCharge {
  charge_id: number;
  due_date: Date;
  installment_no: number;
  /** still unpaid, in paise */
  due: number;
}

/** Orders charges oldest-due first — the order a payment is applied in by default. */
export function byPaymentPriority(a: DueCharge, b: DueCharge): number {
  return (
    a.due_date.getTime() - b.due_date.getTime() ||
    a.installment_no - b.installment_no ||
    a.charge_id - b.charge_id
  );
}

export interface AllocationLine {
  charge_id: number;
  amount: number;
}

/** Applies `amountPaise` to the oldest dues first. Whatever does not fit is returned as `unallocated`. */
export function allocateOldestFirst(charges: DueCharge[], amountPaise: number): { lines: AllocationLine[]; unallocated: number } {
  let left = amountPaise;
  const lines: AllocationLine[] = [];
  for (const c of [...charges].sort(byPaymentPriority)) {
    if (left <= 0) break;
    if (c.due <= 0) continue;
    const take = Math.min(c.due, left);
    lines.push({ charge_id: c.charge_id, amount: take });
    left -= take;
  }
  return { lines, unallocated: left };
}

export interface DiscountTarget {
  charge_id: number;
  category_id: number;
  due_date: Date;
  installment_no: number;
  /** the charge's demand in paise — what a percentage discount is taken from */
  amount: number;
  /** most that can still be taken off this charge, in paise */
  room: number;
}

/**
 * How much of one concession lands on each matching charge (paise, never more
 * than the charge's `room`).
 *   percent — that % of every matching charge's demand
 *   amount  — a fixed total, spent on matching charges oldest-due first
 */
export function distributeDiscount(
  concession: { mode: 'percent' | 'amount'; value: number; category_id: number | null },
  targets: DiscountTarget[],
): Map<number, number> {
  const out = new Map<number, number>();
  const matching = targets
    .filter((t) => concession.category_id === null || t.category_id === concession.category_id)
    .sort((a, b) => a.due_date.getTime() - b.due_date.getTime() || a.installment_no - b.installment_no || a.charge_id - b.charge_id);

  if (concession.mode === 'percent') {
    for (const t of matching) {
      const want = Math.round((t.amount * concession.value) / 100);
      const give = Math.max(0, Math.min(want, t.room));
      if (give > 0) out.set(t.charge_id, give);
    }
    return out;
  }

  let left = toPaise(concession.value);
  for (const t of matching) {
    if (left <= 0) break;
    const give = Math.max(0, Math.min(left, t.room));
    if (give > 0) {
      out.set(t.charge_id, give);
      left -= give;
    }
  }
  return out;
}

export type ChargeState = 'cancelled' | 'paid' | 'overdue' | 'partial' | 'pending';

/** Display state of one charge. `due` is what is still unpaid, in paise. */
export function chargeState(args: { cancelled: boolean; payable: number; paid: number; dueDate: Date; today: Date }): ChargeState {
  if (args.cancelled) return 'cancelled';
  const due = args.payable - args.paid;
  if (due <= 0) return 'paid';
  if (daysBetween(args.dueDate, args.today) > 0) return 'overdue';
  return args.paid > 0 ? 'partial' : 'pending';
}
