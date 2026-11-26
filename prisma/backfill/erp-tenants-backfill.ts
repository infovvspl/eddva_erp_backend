/**
 * Fills the registry (erp_tenants) with every institute the ERP's data already refers to: one row per distinct
 * institute id, edition SCHOOL, status ACTIVE, source BACKFILL, no platform tenant. It only ADDS rows: it never changes
 * or deletes one, and running it twice changes nothing (the second run finds nothing missing).
 *
 *   npx ts-node prisma/backfill/erp-tenants-backfill.ts                     DRY RUN (the default): shows what it would add
 *   npx ts-node prisma/backfill/erp-tenants-backfill.ts --apply             adds the missing rows
 *   npx ts-node prisma/backfill/erp-tenants-backfill.ts --confirm=<database name>   (only for a database that is not local)
 *
 * Safety: prints the database host first; refuses a non-local database without --confirm=<its name>; writes nothing
 * unless --apply is given. REVIEW the dry run first: an id that is demo or orphan data would be registered too.
 */
import { PrismaClient } from '@prisma/client';
import { CliSafetyError, assertMayConnect, describeDatabase, formatTarget, parseCliArgs } from '../../src/tenancy/cli-safety';
import { Db, analyse, backfillMissing, formatAnalysis } from '../../src/tenancy/institute-coverage';

async function main(): Promise<number> {
  const options = parseCliArgs(process.argv.slice(2));
  if (!process.env.DATABASE_URL) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('dotenv').config();
    } catch {
      /* no dotenv: DATABASE_URL must be in the environment */
    }
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new CliSafetyError('DATABASE_URL is not set');

  const target = describeDatabase(url);
  console.log(formatTarget(target));
  assertMayConnect(target, options);
  console.log(options.apply ? 'Mode: APPLY (rows will be added)\n' : 'Mode: DRY RUN (nothing will be written; add --apply to write)\n');

  const prisma = new PrismaClient({ datasourceUrl: url });
  try {
    const db = prisma as unknown as Db;
    const before = await analyse(db, null);
    for (const line of formatAnalysis(before, 'Before:')) console.log(line);

    const missing = before.coverage.missing;
    if (missing.length === 0) {
      console.log('\nNothing to do: every institute in the data is already registered.');
      return 0;
    }
    if (!options.apply) {
      console.log(`\nDry run: would add ${missing.length} institute(s) to the registry. Nothing was written.`);
      return 0;
    }
    const added = await backfillMissing(db, missing);
    console.log(`\nAdded ${added} institute(s).`);
    const after = await analyse(db, null);
    for (const line of formatAnalysis(after, 'After:')) console.log(line);
    return after.coverage.missing.length === 0 ? 0 : 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().then(
  (code) => process.exit(code),
  (e: Error) => {
    console.error(`Failed: ${e.message}`);
    process.exit(e instanceof CliSafetyError ? 2 : 1);
  },
);
