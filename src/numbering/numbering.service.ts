import { Injectable } from '@nestjs/common';
import { DocumentType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isSeriesKey, SERIES, type SeriesKey } from './document-series';
import { getDocumentFormat, renderYearly, standardYearlyPrefix } from './document-formats';
import { nextInstituteNumber, type RawClient } from './institute-sequence';

/** The per-institute series of a DocumentType. Voucher types are numbered by Accounts itself (per financial year row). */
function seriesOf(documentType: DocumentType): SeriesKey {
  if (!isSeriesKey(documentType)) throw new Error(`No per-institute number series for ${documentType}`);
  return documentType;
}

@Injectable()
export class NumberingService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Get current financial year string (e.g., "2026-27" for April 2026 - March 2027)
   */
  getFinancialYear(date: Date = new Date()): string {
    const month = date.getMonth() + 1; // 1-12
    const year = date.getFullYear();

    let startYear: number;
    let endYear: number;

    if (month >= 4) {
      startYear = year;
      endYear = year + 1;
    } else {
      startYear = year - 1;
      endYear = year;
    }

    const endYearStr = String(endYear).slice(-2);
    return `${startYear}-${endYearStr}`;
  }

  /**
   * Default prefix mapping by DocumentType
   */
  getPrefix(documentType: DocumentType, financialYear: string): string {
    switch (documentType) {
      case DocumentType.VISITOR_BADGE:
        return `BADGE/${financialYear}/`;
      case DocumentType.CANTEEN_ORDER:
        return `SO/${financialYear}/`;
      case DocumentType.SP_PURCHASE_ORDER:
        return `PO/${financialYear}/`;
      case DocumentType.SP_GRN:
        return `GRN/${financialYear}/`;
      case DocumentType.SP_PURCHASE_INVOICE:
        return `PI/${financialYear}/`;
      case DocumentType.SP_SALES_ORDER:
        return `SPSO/${financialYear}/`;
      case DocumentType.SP_SALES_INVOICE:
        return `SI/${financialYear}/`;
      default:
        return `DOC/${financialYear}/`;
    }
  }

  /**
   * The next number of a document kind FOR ONE INSTITUTE, e.g. `SI/2026-27/00043`. The counter is per institute and per
   * financial year (see institute-sequence.ts); the first number of a year continues from the institute's highest existing
   * one. An institute prefix, if set, gives `EDN/2026-27/0044`. Pass the caller's transaction so a failed save gives the
   * number back. Before 19 Nov 2026 this was one counter shared by every institute.
   */
  async generateNextNumber(
    documentType: DocumentType,
    instituteId: string,
    date: Date = new Date(),
    txPrisma?: any,
  ): Promise<string> {
    const client: RawClient = txPrisma || this.prisma;
    const series = seriesOf(documentType);
    if (!SERIES[series].yearly) throw new Error(`${documentType} is a code; use generateNextCode`);
    const fy = this.getFinancialYear(date);
    const n = await nextInstituteNumber(client, { instituteId, series, financialYear: fy, seedPrefix: standardYearlyPrefix(series, fy) });
    return renderYearly(series, fy, n, await getDocumentFormat(client, instituteId, series));
  }

  /**
   * The next master-data code FOR ONE INSTITUTE (customer `CN/00002`, vendor `VN/...`, item `IT/...`). Codes never reset:
   * one counter per institute, stored under financial year "ALL", continuing from the institute's highest existing code.
   */
  async generateNextCode(
    documentType: DocumentType,
    prefix: string,
    instituteId: string,
    txPrisma?: any,
  ): Promise<string> {
    const client: RawClient = txPrisma || this.prisma;
    const series = seriesOf(documentType);
    if (SERIES[series].yearly) throw new Error(`${documentType} is a yearly document; use generateNextNumber`);
    const n = await nextInstituteNumber(client, { instituteId, series, financialYear: 'ALL', seedPrefix: prefix });
    return `${prefix}${String(n).padStart(5, '0')}`;
  }
}
