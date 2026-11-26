/**
 * READ-ONLY. Checks that every institute the ERP's data refers to is in the registry (erp_tenants).
 * Exit code 0 only when nothing is missing, so it can be a gate.
 *
 *   npx ts-node prisma/backfill/erp-tenants-verify.ts
 *   npx ts-node prisma/backfill/erp-tenants-verify.ts --lms-list=institutes.txt
 *   npx ts-node prisma/backfill/erp-tenants-verify.ts --confirm=<database name>     (only for a database that is not local)
 *
 * --lms-list is a file of institute ids exported from the LMS (one per line, or a CSV whose first column is the id). With
 * it the report also shows institutes in the ERP's data that the LMS does not know (demo or orphan data) and LMS
 * institutes that are not registered yet.
 *
 * Safety: prints the database host first; refuses a non-local database without --confirm=<its name>. Never writes.
 */
import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { CliSafetyError, assertMayConnect, describeDatabase, formatTarget, parseCliArgs } from '../../src/tenancy/cli-safety';
import { Db, analyse, formatAnalysis, parseLmsList } from '../../src/tenancy/institute-coverage';

async function main(): Promise<number> {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.apply) throw new CliSafetyError('this script only reads; --apply belongs to erp-tenants-backfill.ts');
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

  const lmsIds = options.lmsList ? parseLmsList(readFileSync(options.lmsList, 'utf8')) : null;
  const prisma = new PrismaClient({ datasourceUrl: url });
  try {
    const analysis = await analyse(prisma as unknown as Db, lmsIds);
    for (const line of formatAnalysis(analysis, `Registry coverage (read-only):`)) console.log(line);
    const ok = analysis.coverage.missing.length === 0;
    console.log(ok ? '\nOK: every institute in the data is in the registry.' : `\nNOT OK: ${analysis.coverage.missing.length} institute(s) are missing. Run erp-tenants-backfill.ts, review, and verify again.`);
    return ok ? 0 : 1;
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
