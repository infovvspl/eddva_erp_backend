import {
  renderYearly,
  standardYearlyPrefix,
  validateFormat,
} from './document-formats';
import { financialYearOf, SERIES } from './document-series';

describe('document number formats', () => {
  it('without an institute prefix a number looks exactly as before', () => {
    expect(renderYearly('SP_SALES_INVOICE', '2026-27', 43, null)).toBe(
      'SI/2026-27/00043',
    );
    expect(renderYearly('HOSTEL_RECEIPT', '2026-27', 7, null)).toBe(
      'HRCPT/2026-27/00007',
    );
    expect(standardYearlyPrefix('SP_PURCHASE_ORDER', '2026-27')).toBe(
      'PO/2026-27/',
    );
  });

  it('with a prefix: EDN/2026-27/0001', () => {
    expect(
      renderYearly('SP_SALES_INVOICE', '2026-27', 1, {
        prefix: 'EDN',
        width: 4,
      }),
    ).toBe('EDN/2026-27/0001');
  });

  it('sales invoice numbers stay within 16 characters (GST); other kinds are not limited', () => {
    expect(() => validateFormat('SP_SALES_INVOICE', 'EDN', 4)).not.toThrow(); // EDN/2026-27/0001 = 16
    expect(() => validateFormat('SP_SALES_INVOICE', 'EDN', 5)).toThrow(
      /16 characters/,
    ); // 17
    expect(() => validateFormat('HOSTEL_RECEIPT', 'EDUNET-HSTL', 5)).toThrow(
      /1 to 10/,
    ); // too long a prefix anyway
    expect(() => validateFormat('HOSTEL_RECEIPT', 'EDN-HSTL', 5)).not.toThrow();
  });

  it('refuses unknown kinds, codes, odd characters and odd widths', () => {
    expect(() => validateFormat('NOPE', 'EDN', 4)).toThrow(/Unknown/);
    expect(() => validateFormat('SP_CUSTOMER', 'EDN', 4)).toThrow(
      /never resets/,
    );
    expect(() => validateFormat('SP_GRN', 'edn', 4)).toThrow(/letters, digits/);
    expect(() => validateFormat('SP_GRN', 'E/D', 4)).toThrow(/letters, digits/);
    expect(() => validateFormat('SP_GRN', 'EDN', 2)).toThrow(/between 3 and 8/);
  });

  it('financial year: April to March, by local time or UTC as each module did before', () => {
    expect(financialYearOf(new Date('2026-04-01T12:00:00Z'), true)).toBe(
      '2026-27',
    );
    expect(financialYearOf(new Date('2027-03-31T12:00:00Z'), true)).toBe(
      '2026-27',
    );
    expect(financialYearOf(new Date('2027-04-01T12:00:00Z'), true)).toBe(
      '2027-28',
    );
  });

  it('every sales invoice default fits the GST limit', () => {
    expect(
      `${SERIES.SP_SALES_INVOICE.code}/2026-27/00001`.length,
    ).toBeLessThanOrEqual(16);
  });
});
