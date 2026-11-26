import { DocumentType, PrismaClient } from '@prisma/client';
import { NumberingService } from './numbering.service';
import { HostelNumberingService } from '../hostel/common/hostel-numbering.service';
import { clearDocumentFormat, setDocumentFormat } from './document-formats';
import { SERIES, type SeriesKey } from './document-series';
import { currentMaximum } from './institute-sequence';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Document numbers per institute AND per financial year, against a REAL PostgreSQL (fix/erp-document-numbering).
 * Before: one counter for all institutes (number_sequences keyed only by document type + year), so every institute's
 * invoice numbers had gaps and showed other institutes' volume.
 *
 * OFF unless ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL database whose name ends in _test (it empties the
 * sales tables and the sequence tables). Prepare with:
 *   createdb erp_numbering_test ; DATABASE_URL=<url> npx prisma migrate deploy
 *   ERP_TEST_DATABASE_URL=<url>?connection_limit=25 npx jest --runInBand src/numbering/institute-numbering.db.spec.ts
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(120_000);

const A = 'inst-num-a';
const B = 'inst-num-b';
const NOV = new Date('2026-11-19T10:00:00Z'); // financial year 2026-27
const APR27 = new Date('2027-04-02T10:00:00Z'); // financial year 2027-28
const TABLES = [
  'sp_sales_invoices',
  'sp_customers',
  'institute_document_sequences',
  'institute_document_formats',
  'hostel_number_sequences',
];

function assertLocalTestDatabase(raw: string): void {
  const u = new URL(raw);
  const database = u.pathname.replace(/^\//, '');
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  if (!local || !database.endsWith('_test')) {
    throw new Error(
      `ERP_TEST_DATABASE_URL must be a LOCAL database whose name ends in _test (got ${u.hostname}/${database})`,
    );
  }
}

suite(
  'document numbers per institute and financial year (real PostgreSQL)',
  () => {
    let prisma: PrismaClient;
    let numbering: NumberingService;
    let customer: Record<string, number>;

    const invoice = (inst: string, invoice_number: string, fy = '2026-27') =>
      prisma.spSalesInvoice.create({
        data: {
          institute_id: inst,
          invoice_number,
          financial_year: fy,
          customer_id: customer[inst],
          invoice_date: NOV,
          created_by: 'test',
        },
      });
    const numbersOf = async (inst: string) =>
      (
        await prisma.spSalesInvoice.findMany({
          where: { institute_id: inst },
          select: { invoice_number: true },
          orderBy: { si_id: 'asc' },
        })
      ).map((r) => r.invoice_number);
    const nextSI = (inst: string, date = NOV, tx?: unknown) =>
      numbering.generateNextNumber(
        DocumentType.SP_SALES_INVOICE,
        inst,
        date,
        tx,
      );

    beforeAll(async () => {
      assertLocalTestDatabase(url!);
      prisma = new PrismaClient({ datasourceUrl: url });
      const existing = new Set(
        (
          await prisma.$queryRawUnsafe<{ tablename: string }[]>(
            `SELECT tablename FROM pg_tables WHERE schemaname = current_schema()`,
          )
        ).map((r) => r.tablename),
      );
      const missing = TABLES.filter((t) => !existing.has(t));
      if (missing.length)
        throw new Error(
          `tables missing from the test database (run prisma migrate deploy): ${missing.join(', ')}`,
        );
      await prisma.$executeRawUnsafe(
        `TRUNCATE ${TABLES.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
      );
      numbering = new NumberingService(prisma as unknown as PrismaService);
      customer = {};
      for (const inst of [A, B])
        customer[inst] = (
          await prisma.spCustomer.create({
            data: {
              institute_id: inst,
              customer_code: 'CN/00001',
              customer_name: `Customer ${inst}`,
            },
          })
        ).customer_id;

      // what the old shared counter left behind: both institutes' numbers interleaved, with gaps
      for (const n of ['00005', '00019', '00042'])
        await invoice(A, `SI/2026-27/${n}`);
      for (const n of ['00006', '00043']) await invoice(B, `SI/2026-27/${n}`);
      await invoice(A, 'SI/2025-26/00999', '2025-26'); // last year's: must not count
    });

    afterAll(async () => {
      await prisma.$executeRawUnsafe(
        `TRUNCATE ${TABLES.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
      );
      await prisma.$disconnect();
    });

    it("each institute's new series continues from ITS OWN current maximum in this financial year", async () => {
      expect(await nextSI(A)).toBe('SI/2026-27/00043');
      expect(await nextSI(B)).toBe('SI/2026-27/00044');
      expect(await nextSI(A)).toBe('SI/2026-27/00044'); // the same number in two institutes is allowed: unique per institute
    });

    it('existing document numbers never change', async () => {
      expect(await numbersOf(A)).toEqual([
        'SI/2026-27/00005',
        'SI/2026-27/00019',
        'SI/2026-27/00042',
        'SI/2025-26/00999',
      ]);
      expect(await numbersOf(B)).toEqual([
        'SI/2026-27/00006',
        'SI/2026-27/00043',
      ]);
    });

    it('a new financial year starts at 1, per institute', async () => {
      expect(await nextSI(A, APR27)).toBe('SI/2027-28/00001');
      expect(await nextSI(B, APR27)).toBe('SI/2027-28/00001');
    });

    it('two receipts at the same moment never get the same number: 40 + 40 concurrent invoices, each in its own transaction, under the real unique rule', async () => {
      const run = (inst: string) =>
        prisma.$transaction(async (tx) => {
          const n = await nextSI(inst, NOV, tx);
          await tx.spSalesInvoice.create({
            data: {
              institute_id: inst,
              invoice_number: n,
              financial_year: '2026-27',
              customer_id: customer[inst],
              invoice_date: NOV,
              created_by: 'race',
            },
          });
          return n;
        });
      const jobs = Array.from({ length: 40 }, () => [run(A), run(B)]).flat();
      const results = await Promise.allSettled(jobs);
      const failed = results.filter((r) => r.status === 'rejected');
      expect(failed).toEqual([]);
      for (const inst of [A, B]) {
        const raced = (
          await prisma.spSalesInvoice.findMany({
            where: { institute_id: inst, created_by: 'race' },
            select: { invoice_number: true },
          })
        ).map((r) => Number(r.invoice_number.slice(-5)));
        expect(new Set(raced).size).toBe(40);
        // no gaps either: exactly the next 40 numbers. Both institutes last issued 44 in the first test (A: 43, 44; B: 44).
        const start = 45;
        expect([...raced].sort((x, y) => x - y)).toEqual(
          Array.from({ length: 40 }, (_, k) => start + k),
        );
      }
    });

    it('the very first number of a series, asked for 30 times at once, still comes out 1..30 with no duplicate', async () => {
      const hostel = new HostelNumberingService(
        prisma as unknown as PrismaService,
      );
      const got = await Promise.all(
        Array.from({ length: 30 }, () =>
          prisma.$transaction((tx) => hostel.next(A, 'RECEIPT', tx, NOV)),
        ),
      );
      expect(new Set(got).size).toBe(30);
      expect(got.map((g) => Number(g.slice(-5))).sort((x, y) => x - y)).toEqual(
        Array.from({ length: 30 }, (_, k) => k + 1),
      );
      expect(got.every((g) => g.startsWith('HRCPT/2026-27/'))).toBe(true);
    });

    it('a transaction that fails gives its number back (no gap)', async () => {
      const before = await nextSI(B);
      await expect(
        prisma.$transaction(async (tx) => {
          await nextSI(B, NOV, tx);
          throw new Error('save failed');
        }),
      ).rejects.toThrow('save failed');
      const after = await nextSI(B);
      expect(Number(after.slice(-5))).toBe(Number(before.slice(-5)) + 1);
    });

    it('optional institute prefix: EDN/2026-27/0001 style, continuing the same counter; other institutes unaffected', async () => {
      const plain = await nextSI(A);
      await setDocumentFormat(prisma, {
        instituteId: A,
        documentType: 'SP_SALES_INVOICE',
        prefix: 'EDN',
        width: 4,
      });
      const prefixed = await nextSI(A);
      expect(prefixed).toBe(
        `EDN/2026-27/${String(Number(plain.slice(-5)) + 1).padStart(4, '0')}`,
      );
      expect((await nextSI(B)).startsWith('SI/2026-27/')).toBe(true);
      await clearDocumentFormat(prisma, {
        instituteId: A,
        documentType: 'SP_SALES_INVOICE',
      });
      expect(await nextSI(A)).toBe(
        `SI/2026-27/${String(Number(prefixed.slice(-4)) + 1).padStart(5, '0')}`,
      );
    });

    it('a prefix that would make a sales invoice number longer than 16 characters (GST) is refused', async () => {
      await expect(
        setDocumentFormat(prisma, {
          instituteId: A,
          documentType: 'SP_SALES_INVOICE',
          prefix: 'EDUNET',
          width: 5,
        }),
      ).rejects.toThrow(/16 characters/);
      await expect(
        setDocumentFormat(prisma, {
          instituteId: A,
          documentType: 'SP_SALES_INVOICE',
          prefix: 'ed n',
          width: 4,
        }),
      ).rejects.toThrow(/letters, digits/);
    });

    it('codes that never reset (customer, vendor, item) are per institute too and continue from the institute maximum', async () => {
      // both institutes already have CN/00001 (created above)
      expect(
        await numbering.generateNextCode(DocumentType.SP_CUSTOMER, 'CN/', A),
      ).toBe('CN/00002');
      expect(
        await numbering.generateNextCode(DocumentType.SP_CUSTOMER, 'CN/', B),
      ).toBe('CN/00002');
    });

    it('every series in the registry points at a real table and column (the first-number query runs for all 15)', async () => {
      for (const key of Object.keys(SERIES) as SeriesKey[]) {
        const prefix = SERIES[key].yearly
          ? `${SERIES[key].code}/2026-27/`
          : `${SERIES[key].code}/`;
        await expect(currentMaximum(prisma, key, A, prefix)).resolves.toEqual(
          expect.any(Number),
        );
      }
    });

    it('the old shared counter table is no longer written', async () => {
      const rows = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM number_sequences`,
      );
      expect(Number(rows[0].n)).toBe(0);
    });
  },
);
