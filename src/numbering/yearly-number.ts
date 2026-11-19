import { financialYearOf, type SeriesKey } from './document-series';
import {
  getDocumentFormat,
  renderYearly,
  standardYearlyPrefix,
} from './document-formats';
import { nextInstituteNumber, type RawClient } from './institute-sequence';

/**
 * The next yearly document number of one institute, formatted (`HRCPT/2026-27/00001`, or `EDN/2026-27/0001` with an
 * institute prefix). `utcYear` keeps each module's existing financial-year rule, so the year in its numbers does not move.
 */
export async function nextYearlyDocumentNumber(
  client: RawClient,
  instituteId: string,
  series: SeriesKey,
  date: Date,
  utcYear: boolean,
): Promise<string> {
  const fy = financialYearOf(date, utcYear);
  const n = await nextInstituteNumber(client, {
    instituteId,
    series,
    financialYear: fy,
    seedPrefix: standardYearlyPrefix(series, fy),
  });
  return renderYearly(
    series,
    fy,
    n,
    await getDocumentFormat(client, instituteId, series),
  );
}
