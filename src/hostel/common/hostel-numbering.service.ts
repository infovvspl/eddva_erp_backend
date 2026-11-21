import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { SeriesKey } from '../../numbering/document-series';
import type { RawClient } from '../../numbering/institute-sequence';
import { nextYearlyDocumentNumber } from '../../numbering/yearly-number';

export type HostelSequenceType = 'GATE_PASS' | 'INVOICE' | 'RECEIPT';

/** Where each kind lives in the per-institute series registry (numbering/document-series.ts; same codes as before). */
const SERIES_OF: Record<HostelSequenceType, SeriesKey> = { GATE_PASS: 'HOSTEL_GATE_PASS', INVOICE: 'HOSTEL_INVOICE', RECEIPT: 'HOSTEL_RECEIPT' };

/**
 * Concurrency-safe document numbers (e.g. `HINV/2026-27/00001`), one counter PER INSTITUTE and per financial year, kept in
 * institute_document_sequences (numbering/institute-sequence.ts). This module's old `hostel_number_sequences` table was one
 * counter for every institute; it is kept but no longer written. Pass the active transaction client so a rolled-back
 * operation also gives its number back.
 */
@Injectable()
export class HostelNumberingService {
  constructor(private readonly prisma: PrismaService) {}

  /** Financial year string, e.g. "2026-27" for April 2026 – March 2027. */
  getFinancialYear(date: Date = new Date()): string {
    const month = date.getUTCMonth() + 1;
    const year = date.getUTCFullYear();
    const startYear = month >= 4 ? year : year - 1;
    return `${startYear}-${String(startYear + 1).slice(-2)}`;
  }

  /**
   * The next number of this kind FOR ONE INSTITUTE, per financial year (before 19 Nov 2026: one counter in hostel_number_sequences
   * shared by every institute). The first number of a year continues from the institute's highest existing one. Pass the
   * active transaction so a rolled-back operation also gives its number back.
   */
  async next(
    instituteId: string,
    type: HostelSequenceType,
    tx?: Prisma.TransactionClient,
    date: Date = new Date(),
  ): Promise<string> {
    return nextYearlyDocumentNumber((tx ?? this.prisma) as unknown as RawClient, instituteId, SERIES_OF[type], date, true);
  }
}
