/**
 * Pure business rules of the CRM — no database, no Nest. Kept separate so they can be unit
 * tested exhaustively; the services call into these and persist the results.
 */

export const r2 = (n: number): number =>
  Math.round((n + Number.EPSILON) * 100) / 100;

/** Prisma Decimal / string / number / null → plain number (0 for null). */
export const num = (v: unknown): number =>
  v === null || v === undefined
    ? 0
    : Number((v as { toString(): string }).toString());

/** Digits-only phone key used for duplicate detection: the last 10 digits (country codes and punctuation drop out). */
export function normPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 7) return null;
  return digits.length > 10 ? digits.slice(-10) : digits;
}

/** A phone number needs 7–15 digits to be plausible. */
export function isPlausiblePhone(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

export function normEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const e = raw.trim().toLowerCase();
  return e || null;
}

/** Emptied strings become null so optional columns stay clean. */
export function clean(v: string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const t = v.trim();
  return t === '' ? null : t;
}

// ── Commission ──────────────────────────────────────────────────────────────

export interface Slab {
  /** Upper bound (inclusive) of this bracket of monthly revenue; null = no upper bound. */
  upto: number | null;
  percent: number;
}

export interface CommissionPlanLike {
  mode: 'flat' | 'slab';
  flat_percent: number;
  slabs: Slab[];
  min_achievement_pct: number;
  bonus_threshold_pct: number | null;
  bonus_percent: number;
}

export interface CommissionLine {
  label: string;
  base: number;
  percent: number;
  amount: number;
}

export interface CommissionResult {
  achievement_pct: number | null;
  commission_amount: number;
  bonus_amount: number;
  total_amount: number;
  breakdown: CommissionLine[];
  note: string | null;
}

/** Returns a message describing what is wrong with the slab list, or null when it is valid. */
export function slabProblem(slabs: unknown): string | null {
  if (!Array.isArray(slabs) || slabs.length === 0)
    return 'A slab plan needs at least one slab';
  let prev = 0;
  for (let i = 0; i < slabs.length; i++) {
    const s = slabs[i] as Partial<Slab> | null;
    if (!s || typeof s !== 'object') return `Slab ${i + 1} is not valid`;
    if (
      typeof s.percent !== 'number' ||
      !(s.percent >= 0 && s.percent <= 100)
    ) {
      return `Slab ${i + 1}: percent must be between 0 and 100`;
    }
    const last = i === slabs.length - 1;
    if (last) {
      if (s.upto !== null && s.upto !== undefined) {
        return 'The last slab must have no upper limit (upto = null) so that all revenue is covered';
      }
    } else {
      if (
        typeof s.upto !== 'number' ||
        !Number.isFinite(s.upto) ||
        s.upto <= prev
      ) {
        return `Slab ${i + 1}: upto must be a number greater than the previous slab's limit`;
      }
      prev = s.upto;
    }
  }
  return null;
}

/** Marginal slabs: each bracket of revenue earns its own percent. */
export function slabLines(revenue: number, slabs: Slab[]): CommissionLine[] {
  const lines: CommissionLine[] = [];
  let from = 0;
  for (const s of slabs) {
    if (revenue <= from) break;
    const top = s.upto == null ? revenue : Math.min(revenue, s.upto);
    const base = top - from;
    if (base > 0) {
      lines.push({
        label: s.upto == null ? `Above ${from}` : `${from} – ${s.upto}`,
        base: r2(base),
        percent: s.percent,
        amount: r2((base * s.percent) / 100),
      });
    }
    if (s.upto == null) break;
    from = s.upto;
  }
  return lines;
}

export function achievementPct(actual: number, target: number): number | null {
  return target > 0 ? r2((actual / target) * 100) : null;
}

/**
 * Commission for one salesperson-month. `revenue` is the month's active sales credited to them,
 * `target` their revenue target for the month (0 when none was set).
 */
export function computeCommission(
  revenue: number,
  target: number,
  plan: CommissionPlanLike,
): CommissionResult {
  const ach = achievementPct(revenue, target);
  // Thresholds are judged on the exact ratio: 99.999% must not be rounded up to 100%.
  const exact = target > 0 ? (revenue / target) * 100 : null;
  const none = (note: string): CommissionResult => ({
    achievement_pct: ach,
    commission_amount: 0,
    bonus_amount: 0,
    total_amount: 0,
    breakdown: [],
    note,
  });
  if (revenue <= 0) return none('No sales this month');
  if (
    plan.min_achievement_pct > 0 &&
    (exact === null || exact < plan.min_achievement_pct)
  ) {
    return none(
      ach === null
        ? `No target set; the plan pays only from ${plan.min_achievement_pct}% achievement`
        : `Achievement ${ach}% is below the ${plan.min_achievement_pct}% minimum`,
    );
  }
  const breakdown: CommissionLine[] =
    plan.mode === 'flat'
      ? [
          {
            label: 'Flat commission',
            base: r2(revenue),
            percent: plan.flat_percent,
            amount: r2((revenue * plan.flat_percent) / 100),
          },
        ]
      : slabLines(revenue, plan.slabs);
  const commission = r2(breakdown.reduce((s, l) => s + l.amount, 0));
  let bonus = 0;
  if (
    plan.bonus_threshold_pct !== null &&
    plan.bonus_percent > 0 &&
    exact !== null &&
    exact >= plan.bonus_threshold_pct
  ) {
    bonus = r2((revenue * plan.bonus_percent) / 100);
    breakdown.push({
      label: `Target bonus (≥ ${plan.bonus_threshold_pct}% achievement)`,
      base: r2(revenue),
      percent: plan.bonus_percent,
      amount: bonus,
    });
  }
  return {
    achievement_pct: ach,
    commission_amount: commission,
    bonus_amount: bonus,
    total_amount: r2(commission + bonus),
    breakdown,
    note: null,
  };
}

// ── Follow-ups ──────────────────────────────────────────────────────────────

/** When the reminder fires: `minutes` before the due time. */
export function remindAtFor(
  dueAt: Date,
  minutes: number | null | undefined,
): Date | null {
  if (minutes === null || minutes === undefined) return null;
  return new Date(dueAt.getTime() - minutes * 60000);
}

/** The escalation level an overdue, still-pending task should be at right now. */
export function escalationLevelFor(
  dueAt: Date,
  now: Date,
  level1Hours: number,
  level2Hours: number,
): 0 | 1 | 2 {
  const overdueMs = now.getTime() - dueAt.getTime();
  if (overdueMs >= level2Hours * 3600000) return 2;
  if (overdueMs >= level1Hours * 3600000) return 1;
  return 0;
}

export const CALL_OUTCOMES = [
  'connected',
  'no_answer',
  'busy',
  'voicemail',
  'wrong_number',
  'callback_requested',
] as const;

export function rate(part: number, whole: number): number | null {
  return whole > 0 ? r2((part / whole) * 100) : null;
}

/** Month list in order, with `YYYY-MM` keys, for bucketing time series. */
export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** A copy of the object without the named keys. */
export function omit<T extends object, K extends keyof T>(
  obj: T,
  ...keys: K[]
): Omit<T, K> {
  const copy = { ...obj };
  for (const k of keys) delete copy[k];
  return copy;
}

/** Text form of any cell / value — objects become JSON, null and undefined become empty. */
export function str(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint')
    return String(v);
  return typeof v === 'string' ? v : '';
}
