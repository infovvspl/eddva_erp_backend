import { isSeriesKey, SERIES, type SeriesKey } from './document-series';
import type { RawClient } from './institute-sequence';

/**
 * Optional institute prefix for a yearly series. Without one a number looks exactly as before: `SI/2026-27/00043`.
 * With prefix EDN and width 4: `EDN/2026-27/0044`. The counter is the same either way, so changing the prefix never
 * restarts or reuses numbers within a financial year.
 */
export type DocumentFormat = { prefix: string; width: number };

const PREFIX_RE = /^[A-Z0-9-]{1,10}$/;
const FY_LENGTH = '2026-27'.length;

export function renderYearly(
  series: SeriesKey,
  financialYear: string,
  n: number,
  format: DocumentFormat | null,
): string {
  const prefix = format?.prefix ?? SERIES[series].code;
  const width = format?.width ?? 5;
  return `${prefix}/${financialYear}/${String(n).padStart(width, '0')}`;
}

/** The standard prefix, the one every number issued before this change used: "SI/2026-27/". */
export const standardYearlyPrefix = (
  series: SeriesKey,
  financialYear: string,
) => `${SERIES[series].code}/${financialYear}/`;

export async function getDocumentFormat(
  client: RawClient,
  instituteId: string,
  series: SeriesKey,
): Promise<DocumentFormat | null> {
  const rows = await client.$queryRaw<{ prefix: string; width: number }[]>`
    SELECT prefix, width FROM institute_document_formats WHERE institute_id = ${instituteId} AND series = ${series}`;
  return rows[0]
    ? { prefix: rows[0].prefix, width: Number(rows[0].width) }
    : null;
}

export function validateFormat(
  series: string,
  prefix: string,
  width: number,
): asserts series is SeriesKey {
  if (!isSeriesKey(series))
    throw new Error(`Unknown document kind "${series}"`);
  const def = SERIES[series];
  if (!def.yearly)
    throw new Error(
      `${def.label} is a code that never resets; it has no institute prefix`,
    );
  if (!PREFIX_RE.test(prefix))
    throw new Error(
      'The prefix may use only capital letters, digits and "-", 1 to 10 of them (letters, digits or hyphen)',
    );
  if (!Number.isInteger(width) || width < 3 || width > 8)
    throw new Error('The number of digits must be between 3 and 8');
  const length = prefix.length + 1 + FY_LENGTH + 1 + width;
  if (def.gstInvoice && length > 16) {
    throw new Error(
      `A sales invoice number may be at most 16 characters (GST); "${prefix}/${'2026-27'}/${'0'.repeat(width - 1)}1" has ${length}. Use a shorter prefix or fewer digits.`,
    );
  }
}

export async function setDocumentFormat(
  client: RawClient,
  args: {
    instituteId: string;
    documentType: string;
    prefix: string;
    width?: number;
  },
): Promise<DocumentFormat> {
  const width = args.width ?? 5;
  const prefix = args.prefix.trim(); // not upper-cased: a lower-case prefix is refused, never silently changed
  validateFormat(args.documentType, prefix, width);
  await client.$queryRaw`
    INSERT INTO institute_document_formats (institute_id, series, prefix, width, updated_at)
    VALUES (${args.instituteId}, ${args.documentType}, ${prefix}, ${width}, now())
    ON CONFLICT (institute_id, series) DO UPDATE SET prefix = EXCLUDED.prefix, width = EXCLUDED.width, updated_at = now()
    RETURNING prefix`;
  return { prefix, width };
}

export async function clearDocumentFormat(
  client: RawClient,
  args: { instituteId: string; documentType: string },
): Promise<void> {
  if (!isSeriesKey(args.documentType))
    throw new Error(`Unknown document kind "${args.documentType}"`);
  await client.$queryRaw`DELETE FROM institute_document_formats WHERE institute_id = ${args.instituteId} AND series = ${args.documentType} RETURNING series`;
}

/**
 * B10: the formats a NEW institute gets from its platform code: every yearly series with the code as prefix. A GST
 * sales invoice number must stay within 16 characters, so it gets fewer digits (at least 3); a code too long for that
 * leaves the invoice series on the standard prefix.
 */
export function prefixFormatsFor(code: string): { series: SeriesKey; prefix: string; width: number }[] {
  const out: { series: SeriesKey; prefix: string; width: number }[] = [];
  for (const [key, def] of Object.entries(SERIES) as [SeriesKey, (typeof SERIES)[SeriesKey]][]) {
    if (!def.yearly) continue;
    const width = def.gstInvoice ? Math.min(5, 16 - code.length - 1 - FY_LENGTH - 1) : 5;
    if (width < 3) continue;
    validateFormat(key, code, width);
    out.push({ series: key, prefix: code, width });
  }
  return out;
}
