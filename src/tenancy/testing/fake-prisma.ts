import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * A small in-memory stand-in for the two registry tables, enough for the service's unit tests: the unique indexes are
 * enforced (and fail with Prisma's own P2002 error), and $transaction rolls everything back when the callback throws.
 * The real database behaviour is covered by the opt-in suite in tenancy.db.spec.ts.
 */
type Row = Record<string, unknown> & { id: string };

function unique(code = 'P2002'): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code, clientVersion: 'test' });
}

class Table {
  rows: Row[] = [];
  constructor(
    private readonly uniques: string[][],
    private readonly defaults: () => Record<string, unknown>,
  ) {}

  private clash(candidate: Row, ignoreId?: string): boolean {
    return this.uniques.some((cols) =>
      this.rows.some((r) => r.id !== ignoreId && cols.every((c) => candidate[c] !== null && candidate[c] !== undefined && r[c] === candidate[c])),
    );
  }

  find(where: Record<string, unknown>): Row | null {
    const key = Object.keys(where)[0];
    const value = where[key];
    const match = (r: Row) => (typeof value === 'object' && value !== null ? Object.entries(value).every(([k, v]) => r[k] === v) : r[key] === value);
    return this.rows.find(match) ?? null;
  }

  create(data: Record<string, unknown>): Row {
    const row = { id: randomUUID(), ...this.defaults(), ...data } as Row;
    if (this.clash(row)) throw unique();
    this.rows.push(row);
    return { ...row };
  }

  update(id: string, data: Record<string, unknown>): Row {
    const row = this.rows.find((r) => r.id === id)!;
    const next = { ...row, ...data, updated_at: new Date() } as Row;
    if (this.clash(next, id)) throw unique();
    Object.assign(row, next);
    return { ...row };
  }
}

export class FakePrisma {
  tenants = new Table([['institute_id'], ['platform_tenant_id'], ['slug']], () => ({ platform_tenant_id: null, slug: null, created_at: new Date(), updated_at: new Date() }));
  branches = new Table([['platform_branch_id'], ['tenant_id', 'code']], () => ({ platform_branch_id: null, status: 'ACTIVE', closed_at: null, created_at: new Date(), updated_at: new Date() }));

  erpTenant = {
    findUnique: async ({ where }: { where: Record<string, unknown> }) => {
      const r = this.tenants.find(where);
      return r ? { ...r } : null;
    },
    create: async ({ data }: { data: Record<string, unknown> }) => this.tenants.create(data),
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => this.tenants.update(where.id, data),
  };

  erpBranch = {
    findUnique: async ({ where }: { where: Record<string, unknown> }) => {
      const r = this.branches.find(where);
      return r ? { ...r } : null;
    },
    create: async ({ data }: { data: Record<string, unknown> }) => this.branches.create(data),
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => this.branches.update(where.id, data),
    count: async ({ where }: { where: Record<string, unknown> }) => this.branches.rows.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v)).length,
  };

  /** B10: institute_document_formats, as the one raw INSERT ... ON CONFLICT DO NOTHING the upsert makes needs it. */
  formats = new Map<string, { prefix: string; width: number }>();
  async $queryRaw<T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T> {
    const sql = strings.join('?');
    if (!/INSERT INTO institute_document_formats/.test(sql)) throw new Error(`FakePrisma: unsupported raw query: ${sql}`);
    const [instituteId, series, prefix, width] = values as [string, string, string, number];
    const key = `${instituteId}|${series}`;
    if (this.formats.has(key)) return [] as unknown as T;
    this.formats.set(key, { prefix, width });
    return [{ series }] as unknown as T;
  }

  async $transaction<T>(fn: (tx: FakePrisma) => Promise<T>): Promise<T> {
    const t = this.tenants.rows.map((r) => ({ ...r }));
    const b = this.branches.rows.map((r) => ({ ...r }));
    const f = new Map(this.formats);
    try {
      return await fn(this);
    } catch (e) {
      this.tenants.rows = t;
      this.branches.rows = b;
      this.formats = f;
      throw e;
    }
  }
}
