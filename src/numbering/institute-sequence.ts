import { SERIES, type SeriesKey } from './document-series';

/** Anything with $queryRaw / $queryRawUnsafe: PrismaService, PrismaClient or an interactive transaction client. */
export type RawClient = {
  $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
};

/**
 * The institute's highest existing number of this kind that starts with `prefix` (e.g. "SI/2026-27/"), or 0.
 * Only the digits right after the prefix count, so other years, other kinds and hand-typed numbers are ignored.
 */
export async function currentMaximum(
  client: RawClient,
  series: SeriesKey,
  instituteId: string,
  prefix: string,
): Promise<number> {
  const d = SERIES[series];
  const rows = await client.$queryRawUnsafe<{ max: bigint | number | null }[]>(
    `SELECT MAX(CAST(substring(${d.numberColumn} FROM $2::int) AS bigint)) AS max
       FROM ${d.table}
      WHERE ${d.instituteColumn} = $1
        AND left(${d.numberColumn}, $3::int) = $4
        AND substring(${d.numberColumn} FROM $2::int) ~ '^[0-9]{1,15}$'`,
    instituteId,
    prefix.length + 1,
    prefix.length,
    prefix,
  );
  return Number(rows[0]?.max ?? 0);
}

/**
 * Takes the next number of (institute, series, financial year). Concurrency-safe:
 *  - a series that exists is advanced by one UPDATE, which locks its row until the caller's transaction ends, so two
 *    documents at the same moment are serialised and never share a number; a rolled-back transaction gives its number back;
 *  - the first number of a series starts after the institute's current maximum (`seedPrefix`). If two requests create the
 *    same series at once, ON CONFLICT turns the second insert into the same +1 update (it waits for the first to commit).
 * Pass the caller's transaction client so the number belongs to the same transaction as the document.
 */
export async function nextInstituteNumber(
  client: RawClient,
  args: {
    instituteId: string;
    series: SeriesKey;
    financialYear: string;
    seedPrefix: string;
  },
): Promise<number> {
  const { instituteId, series, financialYear, seedPrefix } = args;
  if (!instituteId) throw new Error('A document number needs the institute');
  const advanced = await client.$queryRaw<{ last_number: number }[]>`
    UPDATE institute_document_sequences
       SET last_number = last_number + 1, updated_at = now()
     WHERE institute_id = ${instituteId} AND series = ${series} AND financial_year = ${financialYear}
    RETURNING last_number`;
  if (advanced.length > 0) return advanced[0].last_number;

  const start =
    (await currentMaximum(client, series, instituteId, seedPrefix)) + 1;
  const created = await client.$queryRaw<{ last_number: number }[]>`
    INSERT INTO institute_document_sequences (institute_id, series, financial_year, last_number, created_at, updated_at)
    VALUES (${instituteId}, ${series}, ${financialYear}, ${start}, now(), now())
    ON CONFLICT (institute_id, series, financial_year)
    DO UPDATE SET last_number = institute_document_sequences.last_number + 1, updated_at = now()
    RETURNING last_number`;
  return created[0].last_number;
}
