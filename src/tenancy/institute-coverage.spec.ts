import {
  Db,
  analyse,
  backfillMissing,
  collectInstituteIds,
  computeCoverage,
  discoverInstituteColumns,
  formatAnalysis,
  parseLmsList,
} from './institute-coverage';

/** A fake database: tables with an institute column, and the registry. Reads the SQL it is given only to tell the queries apart. */
function fakeDb(tables: Record<string, { column: string; values: (string | null)[] }>, registry: Record<string, string> = {}) {
  const queries: string[] = [];
  const created: string[] = [];
  const reg = new Map(Object.entries(registry));
  const db: Db = {
    $queryRawUnsafe: (async (query: string, ...values: unknown[]) => {
      queries.push(query);
      if (query.includes('information_schema.columns')) {
        const excluded = new Set(values[0] as string[]);
        return Object.entries(tables)
          .filter(([t]) => !excluded.has(t))
          .map(([t, v]) => ({ table_name: t, column_name: v.column }));
      }
      const m = query.match(/FROM "((?:[^"]|"")+)"/);
      const table = m![1].replace(/""/g, '"');
      const counts = new Map<string, number>();
      for (const v of tables[table].values) if (v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
      return [...counts].map(([id, n]) => ({ id, n }));
    }) as Db['$queryRawUnsafe'],
    erpTenant: {
      findMany: async () => [...reg].map(([institute_id, status]) => ({ institute_id, status })),
      createMany: async ({ data }) => {
        let count = 0;
        for (const d of data) if (!reg.has(d.institute_id)) { reg.set(d.institute_id, d.status); created.push(d.institute_id); count++; }
        return { count };
      },
    },
  };
  return { db, queries, created, reg };
}

describe('discoverInstituteColumns', () => {
  it('finds every table with an institute column, in both spellings, and leaves out the registry itself', async () => {
    const { db } = fakeDb({
      front_office_visitors: { column: 'institute_id', values: [] },
      users: { column: 'instituteId', values: [] },
      erp_tenants: { column: 'institute_id', values: ['x'] },
      _prisma_migrations: { column: 'institute_id', values: [] },
    });
    expect(await discoverInstituteColumns(db)).toEqual([
      { table: 'front_office_visitors', column: 'institute_id' },
      { table: 'users', column: 'instituteId' },
    ]);
  });

  it('asks the database (information_schema) instead of using a list, so a new table is covered', async () => {
    const { db, queries } = fakeDb({ brand_new_table: { column: 'institute_id', values: ['s1'] } });
    expect(await discoverInstituteColumns(db)).toEqual([{ table: 'brand_new_table', column: 'institute_id' }]);
    expect(queries[0]).toMatch(/information_schema\.columns/);
    expect(queries[0]).toMatch(/current_schema\(\)/);
  });
});

describe('collectInstituteIds', () => {
  it('collects the distinct non-blank ids with the tables and row counts they were found in', async () => {
    const { db } = fakeDb({
      a: { column: 'institute_id', values: ['s1', 's1', 's2', null] },
      b: { column: 'instituteId', values: ['s1', 's3'] },
    });
    const r = await collectInstituteIds(db, await discoverInstituteColumns(db));
    expect([...r.ids.keys()].sort()).toEqual(['s1', 's2', 's3']);
    expect(Object.fromEntries(r.ids.get('s1')!.tables)).toEqual({ a: 2, b: 1 });
  });

  it('NULL is not an institute; a blank string is counted separately as a warning, not as an institute', async () => {
    const { db } = fakeDb({ a: { column: 'institute_id', values: [null, '', '   ', 's1'] } });
    const r = await collectInstituteIds(db, await discoverInstituteColumns(db));
    expect([...r.ids.keys()]).toEqual(['s1']);
    expect(r.blankRows).toBe(2);
  });

  it('quotes table and column names (a name with a quote cannot break out of the query)', async () => {
    const { db, queries } = fakeDb({ 'we"ird': { column: 'institute_id', values: ['s1'] } });
    await collectInstituteIds(db, [{ table: 'we"ird', column: 'institute_id' }]);
    expect(queries[0]).toContain('FROM "we""ird"');
  });
});

describe('computeCoverage', () => {
  const reg = new Map([['s1', 'ACTIVE'], ['s2', 'SUSPENDED'], ['s4', 'TRIAL']]);

  it('missing = in the data but not in the registry', () => {
    expect(computeCoverage(new Set(['s1', 's3', 's5']), reg, null).missing).toEqual(['s3', 's5']);
  });

  it('is empty (the gate passes) when everything is registered, whatever its status', () => {
    expect(computeCoverage(new Set(['s1', 's2', 's4']), reg, null).missing).toEqual([]);
  });

  it('reports suspended institutes that still have data, and registered institutes with none', () => {
    const c = computeCoverage(new Set(['s1', 's2']), reg, null);
    expect(c.suspendedWithData).toEqual(['s2']);
    expect(c.registeredWithoutData).toEqual(['s4']);
  });

  it('compares ids exactly (case and trailing spaces matter)', () => {
    expect(computeCoverage(new Set(['S1', 's1 ']), reg, null).missing).toEqual(['S1', 's1 ']);
  });

  it('without an LMS list it says nothing about the LMS; with one it reports both directions', () => {
    expect(computeCoverage(new Set(['s1']), reg, null)).toMatchObject({ unknownToLms: null, lmsNotRegistered: null });
    const c = computeCoverage(new Set(['s1', 'demo']), new Map([['s1', 'ACTIVE']]), new Set(['s1', 's9']));
    expect(c.unknownToLms).toEqual(['demo']);
    expect(c.lmsNotRegistered).toEqual(['s9']);
  });
});

describe('parseLmsList', () => {
  it('reads one id per line, or the first column of a CSV, skipping blanks, comments and a header', () => {
    const text = '# exported 2026-11-13\r\ninstitute_id,name\r\ns1,"School One"\r\n\r\n  s2  \r\n"s3",x\r\nid\r\n';
    expect([...parseLmsList(text)].sort()).toEqual(['s1', 's2', 's3']);
  });
  it('an empty file is an empty list (so "unknown to LMS" will list everything: that is the honest answer)', () => {
    expect(parseLmsList('').size).toBe(0);
  });
});

describe('backfillMissing', () => {
  it('registers each missing institute as source BACKFILL, edition SCHOOL, ACTIVE, and reports how many', async () => {
    const { db, created, reg } = fakeDb({}, {});
    expect(await backfillMissing(db, ['s1', 's2'])).toBe(2);
    expect(created).toEqual(['s1', 's2']);
    expect(reg.get('s1')).toBe('ACTIVE');
  });

  it('does nothing for an empty list, and never touches an existing row (a second run adds 0)', async () => {
    const { db, created, reg } = fakeDb({}, { s1: 'SUSPENDED' });
    expect(await backfillMissing(db, [])).toBe(0);
    expect(await backfillMissing(db, ['s1'])).toBe(0);
    expect(created).toEqual([]);
    expect(reg.get('s1')).toBe('SUSPENDED');
  });
});

describe('analyse + formatAnalysis (the report a person reads)', () => {
  it('lists what is missing, with where it was found, and is silent about nothing important', async () => {
    const { db } = fakeDb(
      { visitors: { column: 'institute_id', values: ['s1', 'ghost', 'ghost', ''] }, users: { column: 'instituteId', values: ['s1'] } },
      { s1: 'ACTIVE', unused: 'ACTIVE' },
    );
    const a = await analyse(db, new Set(['s1', 'lmsonly']));
    const text = formatAnalysis(a, 'Check:').join('\n');
    expect(text).toContain('institute columns found: 2 (in 2 tables)');
    expect(text).toContain('MISSING from the registry (would be refused by enforce): 1');
    expect(text).toContain('- ghost   (visitors:2)');
    expect(text).toContain('registered without data (normal for a new tenant): 1');
    expect(text).toContain('WARNING: 1 row(s) have a blank');
    expect(text).toContain('NOT in the LMS list');
    expect(text).toContain('- lmsonly');
  });

  it('after a backfill there is nothing missing', async () => {
    const { db } = fakeDb({ a: { column: 'institute_id', values: ['s1', 's2'] } }, {});
    const before = await analyse(db, null);
    await backfillMissing(db, before.coverage.missing);
    expect((await analyse(db, null)).coverage.missing).toEqual([]);
  });
});
