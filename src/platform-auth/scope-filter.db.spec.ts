import { PrismaClient } from '@prisma/client';
import vectors from './contract/authorize-vectors.json';
import { Grant } from './authorize';
import { PlatformAccess } from './platform-access';
import { scopeFilter } from './scope-filter';
import { describeDatabase } from '../tenancy/cli-safety';

/**
 * scopeFilter() against a REAL PostgreSQL through Prisma, because only the real query engine can say what a where clause means
 * (an in-memory evaluator once agreed with an empty `OR` that Prisma ignores). OFF unless ERP_TEST_DATABASE_URL is set; refuses
 * anything but a local database whose name ends in _test (it empties front_office_visitors). Prepare with:
 *   createdb erp_wp3b_test ; DATABASE_URL=<url> npx prisma migrate deploy
 *   ERP_TEST_DATABASE_URL=<url> npx jest --runInBand src/platform-auth/scope-filter.db.spec.ts
 * Run the DB specs one at a time (--runInBand) when they share a database: this one writes rows the tenancy DB spec would see.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const A = 'a3f5c9d2-7e14-4b86-90ac-1d2e3f4a5b6c';
const B = 'd81b3e60-95fa-4a2c-b7d4-8c0e6f1a2b39';
const C = '3c9f1e2a-6b7d-4c8e-9a1b-2d3e4f5a6b7c';
const ME = 'lms_coaching:6f1c2d0e-3b7a-4c58-9e21-5a4d7b8c9f10';
const erpId = (p: string) => `erp-${p}`;

suite('scopeFilter against a real PostgreSQL', () => {
  let prisma: PrismaClient;

  beforeAll(() => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) {
      throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL database whose name ends in _test (got ${target.host}/${target.database})`);
    }
    prisma = new PrismaClient({ datasourceUrl: url });
  });
  afterAll(async () => {
    // leave nothing behind: the tenancy DB spec scans every table for institutes and would find these rows
    await prisma.$executeRawUnsafe('TRUNCATE front_office_visitors RESTART IDENTITY CASCADE');
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE front_office_visitors RESTART IDENTITY CASCADE');
  });

  const access = (grants: Grant[], over: Partial<PlatformAccess> = {}): { platformAccess: PlatformAccess } => ({
    platformAccess: {
      userRef: ME,
      instituteId: 'inst-1',
      tenantId: 't',
      platformTenantId: 'pt',
      edition: 'COACHING',
      mods: ['erp.front_office'],
      grants,
      key: 'erp.sample.view',
      effectiveScope: 'all',
      branch: null,
      branches: new Map([A, B, C].map((p) => [p, { id: erpId(p), code: p.slice(0, 4), status: 'ACTIVE' as const }])),
      ...over,
    },
  });

  const insert = (name: string, institute: string, branch: string | null, createdBy: string | null) =>
    prisma.frontOfficeVisitor.create({ data: { full_name: name, institute_id: institute, branch_id: branch === null ? null : erpId(branch), created_by: createdBy } });

  const seed = async () => {
    await insert('A mine', 'inst-1', A, ME);
    await insert('A other', 'inst-1', A, 'lms_coaching:2e7b4c18-9d3a-4f60-a5e1-7c8d9e0f1a2b');
    await insert('B mine', 'inst-1', B, ME);
    await insert('B other', 'inst-1', B, '42');
    await insert('C other', 'inst-1', C, null);
    await insert('no branch', 'inst-1', null, ME);
    await insert('foreign A', 'inst-2', A, ME);
    await insert('foreign none', 'inst-2', null, ME);
  };

  const names = async (grants: Grant[], over: Partial<PlatformAccess> = {}) =>
    (await prisma.frontOfficeVisitor.findMany({ where: scopeFilter(access(grants, over), 'FrontOfficeVisitor') as never, orderBy: { visitor_id: 'asc' } })).map((r) => r.full_name);

  it('no grants: NOTHING comes back (not the whole institute)', async () => {
    await seed();
    expect(await names([])).toEqual([]);
  });

  it('a grant for another key, or only team, or only unknown branches: nothing', async () => {
    await seed();
    expect(await names([{ b: ['*'], p: ['erp.other.view:all'] }])).toEqual([]);
    expect(await names([{ b: ['*'], p: ['erp.sample.view:team'] }])).toEqual([]);
    expect(await names([{ b: ['99999999-0000-4000-8000-000000000000'], p: ['erp.sample.view:all'] }])).toEqual([]);
  });

  it('own with "*": rows I created in any branch; not the branchless one, not other users, not another institute', async () => {
    await seed();
    expect(await names([{ b: ['*'], p: ['erp.sample.view:own'] }])).toEqual(['A mine', 'B mine']);
  });

  it('own in A only', async () => {
    await seed();
    expect(await names([{ b: [A], p: ['erp.sample.view:own'] }])).toEqual(['A mine']);
  });

  it('branch in A', async () => {
    await seed();
    expect(await names([{ b: [A], p: ['erp.sample.view:branch'] }])).toEqual(['A mine', 'A other']);
  });

  it('branch with "*": every row that has a branch (the branchless row stays out)', async () => {
    await seed();
    expect(await names([{ b: ['*'], p: ['erp.sample.view:branch'] }])).toEqual(['A mine', 'A other', 'B mine', 'B other', 'C other']);
  });

  it('all with "*": the whole institute including the branchless row, never another institute', async () => {
    await seed();
    expect(await names([{ b: ['*'], p: ['erp.sample.view:all'] }])).toEqual(['A mine', 'A other', 'B mine', 'B other', 'C other', 'no branch']);
  });

  it('Sales Executive in A + Branch Admin in B: own rows in A, everything in B, nothing in C', async () => {
    await seed();
    const grants = [
      { b: [A], p: ['erp.sample.view:own'] },
      { b: [B], p: ['erp.sample.view:all'] },
    ];
    expect(await names(grants)).toEqual(['A mine', 'B mine', 'B other']);
  });

  it('a legacy created_by (no colon) never matches a platform user', async () => {
    await seed();
    await insert('legacy-owned', 'inst-1', A, '42');
    expect(await names([{ b: [A], p: ['erp.sample.view:own'] }])).toEqual(['A mine']);
  });

  it('every contract list vector gives the contract answer (a row assigned to the caller is stored as created by the caller: the same for that user)', async () => {
    let ran = 0;
    for (const c of vectors.lists) {
      if (!c.mods.includes('erp.front_office') && c.key.startsWith('erp.')) continue; // the module gate is the guard's job
      await prisma.$executeRawUnsafe('TRUNCATE front_office_visitors RESTART IDENTITY CASCADE');
      for (const r of c.records) {
        await prisma.frontOfficeVisitor.create({ data: { full_name: r.id, institute_id: 'inst-1', branch_id: r.branchId === null ? null : erpId(r.branchId), created_by: r.assignedTo === c.sub ? c.sub : r.createdBy } });
      }
      const got = await names(c.grants as Grant[], { userRef: c.sub, mods: c.mods, key: c.key });
      expect({ case: c.name, got: got.sort() }).toEqual({ case: c.name, got: [...c.expectVisible].sort() });
      ran += 1;
    }
    expect(ran).toBe(vectors.lists.length - 1); // all but the not-bought-module case, which the guard answers
  });
});
