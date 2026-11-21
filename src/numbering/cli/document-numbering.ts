/**
 * Document numbering per institute, from the command line.
 *
 *   npm run document-numbering -- show       --institute <id>
 *   npm run document-numbering -- set-prefix --institute <id> --type SP_SALES_INVOICE --prefix EDN [--width 4]
 *   npm run document-numbering -- clear-prefix --institute <id> --type SP_SALES_INVOICE
 *
 * Built code: node dist/numbering/cli/document-numbering.js <same arguments>
 *
 * `show` lists every document kind with the institute's prefix (if any) and its counter per financial year.
 * A prefix applies to numbers issued from now on; existing numbers never change and the counter continues.
 * Uses DATABASE_URL and prints which database it talks to before doing anything.
 */
import { PrismaClient } from '@prisma/client';
import {
  clearDocumentFormat,
  getDocumentFormat,
  setDocumentFormat,
} from '../document-formats';
import { SERIES, type SeriesKey } from '../document-series';

const args = process.argv.slice(2);
const command = args[0];
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

function databaseLabel(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.hostname}:${u.port || 5432}${u.pathname}${u.searchParams.get('schema') ? ` (schema ${u.searchParams.get('schema')})` : ''}`;
  } catch {
    return '(unreadable DATABASE_URL)';
  }
}

async function main(): Promise<number> {
  const institute = opt('institute');
  if (
    !['show', 'set-prefix', 'clear-prefix'].includes(command ?? '') ||
    !institute
  ) {
    console.log(
      'Usage:\n  document-numbering show --institute <id>\n  document-numbering set-prefix --institute <id> --type <KIND> --prefix <PREFIX> [--width 4]\n  document-numbering clear-prefix --institute <id> --type <KIND>',
    );
    console.log(`Kinds: ${Object.keys(SERIES).join(', ')}`);
    return 2;
  }
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set.');
    return 2;
  }
  console.log(`Database: ${databaseLabel(process.env.DATABASE_URL)}`);
  const prisma = new PrismaClient();
  try {
    if (command === 'set-prefix') {
      const f = await setDocumentFormat(prisma, {
        instituteId: institute,
        documentType: opt('type') ?? '',
        prefix: opt('prefix') ?? '',
        width: opt('width') ? Number(opt('width')) : undefined,
      });
      console.log(
        `From now on: ${f.prefix}/<financial year>/${'0'.repeat(f.width - 1)}1 style. Existing numbers are unchanged; the counter continues.`,
      );
      return 0;
    }
    if (command === 'clear-prefix') {
      await clearDocumentFormat(prisma, {
        instituteId: institute,
        documentType: opt('type') ?? '',
      });
      console.log(
        'Prefix removed: numbers go back to the standard format; the counter continues.',
      );
      return 0;
    }
    const counters = await prisma.$queryRaw<
      { series: string; financial_year: string; last_number: number }[]
    >`
      SELECT series, financial_year, last_number FROM institute_document_sequences WHERE institute_id = ${institute} ORDER BY series, financial_year`;
    for (const key of Object.keys(SERIES) as SeriesKey[]) {
      const f = await getDocumentFormat(prisma, institute, key);
      const mine = counters
        .filter((c) => c.series === key)
        .map((c) => `${c.financial_year}: last ${c.last_number}`);
      const style = SERIES[key].yearly
        ? `${f?.prefix ?? SERIES[key].code}/<year>/${'0'.repeat((f?.width ?? 5) - 1)}1`
        : `${SERIES[key].code}/00001 (never resets)`;
      console.log(
        `${key.padEnd(24)} ${style.padEnd(28)} ${mine.join(', ') || 'no number issued yet'}`,
      );
    }
    return 0;
  } catch (e) {
    console.error(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

// exitCode, not process.exit(): lets Prisma close its connection cleanly first
void main().then((code) => {
  process.exitCode = code;
});
