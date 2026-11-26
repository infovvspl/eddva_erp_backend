/**
 * A tiny evaluator for the subset of Prisma `where` that scopeFilter() produces (equality, { in }, { not: null }, AND, OR),
 * so a test can run a filter over plain objects and compare it with the contract's list vectors. An empty OR is false
 * (as in Prisma), an empty object is true.
 */
export type Row = Record<string, unknown>;

export function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Record<string, unknown>[]).every((w) => matches(row, w));
    if (key === 'OR') return (cond as Record<string, unknown>[]).some((w) => matches(row, w));
    const value = row[key] ?? null;
    if (cond !== null && typeof cond === 'object') {
      const c = cond as { in?: unknown[]; not?: unknown };
      if (c.in) return c.in.includes(value);
      if ('not' in c) return value !== c.not;
      throw new Error(`where-evaluator: unsupported condition ${JSON.stringify(cond)}`);
    }
    return value === cond;
  });
}
