/**
 * Finds every institute the ERP's data refers to, and compares it with the registry (erp_tenants).
 *
 * The columns are DISCOVERED from information_schema each time (every table with a column called institute_id or
 * instituteId), not listed by hand, so a table added next month is covered without anyone remembering to update a list.
 * Today that is 190 columns. Nothing here knows about a particular module.
 */
export interface Db {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  erpTenant: {
    findMany(args: { select: { institute_id: true; status: true } }): Promise<{ institute_id: string; status: string }[]>;
    createMany(args: { data: { institute_id: string; name: string; edition: 'SCHOOL'; status: 'ACTIVE'; source: 'BACKFILL' }[]; skipDuplicates: true }): Promise<{ count: number }>;
  };
}

export interface InstituteColumn {
  table: string;
  column: string;
}

/** The registry's own tables are not data: they must not count as "data that refers to an institute". */
const OWN_TABLES = ['erp_tenants', 'erp_branches', '_prisma_migrations'];

export async function discoverInstituteColumns(db: Db): Promise<InstituteColumn[]> {
  const rows = await db.$queryRawUnsafe<{ table_name: string; column_name: string }[]>(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND column_name IN ('instituteId', 'institute_id')
       AND data_type IN ('text', 'character varying')
       AND table_name <> ALL($1::text[])
     ORDER BY table_name, column_name`,
    OWN_TABLES,
  );
  return rows.map((r) => ({ table: r.table_name, column: r.column_name }));
}

const ident = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export interface InstituteUse {
  /** table -> number of rows that carry this institute */
  tables: Map<string, number>;
}

export interface CollectedIds {
  /** every distinct non-blank institute id found, with where it was found */
  ids: Map<string, InstituteUse>;
  /** rows whose institute column is an empty or blank string (not NULL) */
  blankRows: number;
}

export async function collectInstituteIds(db: Db, columns: readonly InstituteColumn[]): Promise<CollectedIds> {
  const ids = new Map<string, InstituteUse>();
  let blankRows = 0;
  for (const { table, column } of columns) {
    const rows = await db.$queryRawUnsafe<{ id: string; n: number }[]>(
      `SELECT ${ident(column)} AS id, count(*)::int AS n FROM ${ident(table)} WHERE ${ident(column)} IS NOT NULL GROUP BY 1`,
    );
    for (const { id, n } of rows) {
      if (id.trim() === '') {
        blankRows += n;
        continue;
      }
      const use = ids.get(id) ?? { tables: new Map<string, number>() };
      use.tables.set(table, (use.tables.get(table) ?? 0) + n);
      ids.set(id, use);
    }
  }
  return { ids, blankRows };
}

/** One institute id per line, or a CSV whose first column is the id. Blank lines and lines starting with # are ignored. */
export function parseLmsList(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const first = line.split(',')[0].trim().replace(/^"|"$/g, '');
    if (first && first.toLowerCase() !== 'id' && first.toLowerCase() !== 'institute_id' && first.toLowerCase() !== 'instituteid') out.add(first);
  }
  return out;
}

export interface Coverage {
  /** In the ERP's data but NOT in the registry: would be refused by ERP_TENANT_CHECK=enforce. Must be empty. */
  missing: string[];
  /** In the registry as SUSPENDED and still in use by data. */
  suspendedWithData: string[];
  /** In the registry, with no data at all (fine: a new tenant). */
  registeredWithoutData: string[];
  /** Only when an LMS list was given: in the ERP's data, but not a known LMS institute (demo or orphan data to decide on). */
  unknownToLms: string[] | null;
  /** Only when an LMS list was given: a known LMS institute with no registry row (it would be refused on first use). */
  lmsNotRegistered: string[] | null;
}

export function computeCoverage(
  found: ReadonlySet<string>,
  registry: ReadonlyMap<string, string>,
  lmsIds: ReadonlySet<string> | null,
): Coverage {
  const sorted = (xs: Iterable<string>) => [...xs].sort();
  return {
    missing: sorted([...found].filter((id) => !registry.has(id))),
    suspendedWithData: sorted([...found].filter((id) => registry.get(id) === 'SUSPENDED')),
    registeredWithoutData: sorted([...registry.keys()].filter((id) => !found.has(id))),
    unknownToLms: lmsIds ? sorted([...found].filter((id) => !lmsIds.has(id))) : null,
    lmsNotRegistered: lmsIds ? sorted([...lmsIds].filter((id) => !registry.has(id))) : null,
  };
}

export async function loadRegistry(db: Db): Promise<Map<string, string>> {
  const rows = await db.erpTenant.findMany({ select: { institute_id: true, status: true } });
  return new Map(rows.map((r) => [r.institute_id, r.status]));
}

/** Adds a registry row (source BACKFILL, edition SCHOOL, status ACTIVE) for each missing institute. Idempotent. */
export async function backfillMissing(db: Db, missing: readonly string[]): Promise<number> {
  if (missing.length === 0) return 0;
  const { count } = await db.erpTenant.createMany({
    data: missing.map((id) => ({ institute_id: id, name: id, edition: 'SCHOOL' as const, status: 'ACTIVE' as const, source: 'BACKFILL' as const })),
    skipDuplicates: true,
  });
  return count;
}

export interface Analysis {
  columns: InstituteColumn[];
  collected: CollectedIds;
  registry: Map<string, string>;
  coverage: Coverage;
}

export async function analyse(db: Db, lmsIds: ReadonlySet<string> | null): Promise<Analysis> {
  const columns = await discoverInstituteColumns(db);
  const collected = await collectInstituteIds(db, columns);
  const registry = await loadRegistry(db);
  return { columns, collected, registry, coverage: computeCoverage(new Set(collected.ids.keys()), registry, lmsIds) };
}

export function formatAnalysis(a: Analysis, heading: string): string[] {
  const { coverage: c } = a;
  const lines = [
    heading,
    `  institute columns found: ${a.columns.length} (in ${new Set(a.columns.map((x) => x.table)).size} tables)`,
    `  distinct institutes in the data: ${a.collected.ids.size}`,
    `  institutes in the registry: ${a.registry.size}`,
    `  MISSING from the registry (would be refused by enforce): ${c.missing.length}`,
  ];
  for (const id of c.missing.slice(0, 50)) {
    const tables = [...(a.collected.ids.get(id)?.tables ?? [])].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([t, n]) => `${t}:${n}`).join(' ');
    lines.push(`    - ${id}   (${tables})`);
  }
  if (c.missing.length > 50) lines.push(`    ... and ${c.missing.length - 50} more`);
  lines.push(`  in use but SUSPENDED: ${c.suspendedWithData.length}${c.suspendedWithData.length ? '  ' + c.suspendedWithData.join(', ') : ''}`);
  lines.push(`  registered without data (normal for a new tenant): ${c.registeredWithoutData.length}`);
  if (a.collected.blankRows > 0) lines.push(`  WARNING: ${a.collected.blankRows} row(s) have a blank (empty) institute id; they cannot be matched to any tenant`);
  if (c.unknownToLms) {
    lines.push(`  in the ERP data but NOT in the LMS list (demo or orphan data? decide before enforcing): ${c.unknownToLms.length}`);
    for (const id of c.unknownToLms.slice(0, 50)) lines.push(`    - ${id}`);
    lines.push(`  in the LMS list but not in the registry (refused on first use under enforce): ${c.lmsNotRegistered!.length}`);
    for (const id of c.lmsNotRegistered!.slice(0, 50)) lines.push(`    - ${id}`);
  }
  return lines;
}
