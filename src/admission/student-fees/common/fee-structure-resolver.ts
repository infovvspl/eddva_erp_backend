import { splitByPercent, toPaise } from './fee-math.util';

export type Scope = 'branch' | 'class' | 'student';

export interface StructureLine {
  structure_id: number;
  scope: Scope;
  category_id: number;
  /** rupees */
  amount: number | string | { toString(): string };
  due_date: Date;
  installment_plan_id: number | null;
  branch_id: number | null;
  program_id: number | null;
  confirmation_id: number | null;
}

export interface StudentRef {
  confirmation_id: number;
  program_id: number;
  branch_id: number | null;
}

export interface PlanItemRef {
  installment_no: number;
  label: string;
  percentage: number | string | { toString(): string };
  due_date: Date;
}

const PRIORITY: Record<Scope, number> = { branch: 1, class: 2, student: 3 };

export function scopeKey(scope: Scope, id: number): string {
  return `${scope}:${id}`;
}

/** Does this line apply to this student at all? */
export function lineAppliesTo(line: StructureLine, student: StudentRef): boolean {
  switch (line.scope) {
    case 'student':
      return line.confirmation_id === student.confirmation_id;
    case 'class':
      return line.program_id === student.program_id;
    case 'branch':
      return student.branch_id !== null && line.branch_id === student.branch_id;
    default:
      return false;
  }
}

/**
 * The lines that actually bill a student: of every category the most specific
 * matching scope wins, so a student line replaces the class line, which
 * replaces the branch line. (A student line of 0 therefore waives a category.)
 */
export function pickEffectiveLines(lines: StructureLine[], student: StudentRef): StructureLine[] {
  const best = new Map<number, StructureLine>();
  for (const line of lines) {
    if (!lineAppliesTo(line, student)) continue;
    const current = best.get(line.category_id);
    if (!current || PRIORITY[line.scope] > PRIORITY[current.scope]) best.set(line.category_id, line);
  }
  return [...best.values()].sort((a, b) => a.category_id - b.category_id);
}

export interface PlannedCharge {
  source_key: string;
  installment_no: number;
  label: string;
  /** paise */
  amount: number;
  due_date: Date;
}

/**
 * Turns one effective line into the charges to raise: a single charge, or one
 * per installment (percentages of the amount, the last installment taking the
 * rounding remainder). Zero-amount lines raise nothing.
 */
export function expandLine(line: StructureLine, categoryName: string, planItems: PlanItemRef[] | null): PlannedCharge[] {
  const total = toPaise(line.amount);
  if (total <= 0) return [];

  if (!planItems || planItems.length === 0) {
    return [
      {
        source_key: `cat:${line.category_id}:0`,
        installment_no: 0,
        label: categoryName,
        amount: total,
        due_date: line.due_date,
      },
    ];
  }

  const items = [...planItems].sort((a, b) => a.installment_no - b.installment_no);
  const parts = splitByPercent(total, items.map((i) => Number(i.percentage.toString())));
  const out: PlannedCharge[] = [];
  items.forEach((item, idx) => {
    if (parts[idx] <= 0) return;
    out.push({
      source_key: `cat:${line.category_id}:${item.installment_no}`,
      installment_no: item.installment_no,
      label: `${categoryName} – ${item.label}`,
      amount: parts[idx],
      due_date: item.due_date,
    });
  });
  return out;
}
