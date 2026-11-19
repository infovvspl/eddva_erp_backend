/**
 * Every numbered document kind that now has a counter per institute (and per financial year when `yearly`).
 * `table` / `numberColumn` / `instituteColumn` say where that kind's existing numbers live: the first number of a series
 * continues from the institute's highest existing number there. They are fixed identifiers used in SQL, never user input.
 *
 * NOT here (unchanged, on purpose): admission numbers (application, hall ticket, receipt, enrolment). Their columns are
 * unique across ALL institutes, and three of their tables have no institute column, so per-institute counters would make
 * the second institute's numbers collide. They need their own migration first (see docs/document-numbering.md).
 */
export type SeriesKey =
  | 'VISITOR_BADGE'
  | 'CANTEEN_ORDER'
  | 'SP_PURCHASE_ORDER'
  | 'SP_GRN'
  | 'SP_PURCHASE_INVOICE'
  | 'SP_SALES_ORDER'
  | 'SP_SALES_INVOICE'
  | 'SP_VENDOR'
  | 'SP_CUSTOMER'
  | 'SP_ITEM'
  | 'HOSTEL_GATE_PASS'
  | 'HOSTEL_INVOICE'
  | 'HOSTEL_RECEIPT'
  | 'ALUMNI_DONATION_RECEIPT'
  | 'STAFF_CODE';

export type SeriesDef = {
  label: string;
  /** standard prefix: "SI" gives SI/2026-27/00001 (yearly) or, for codes, SI/00001 */
  code: string;
  /** true: the counter restarts every financial year; false: a code that never resets (stored under "ALL") */
  yearly: boolean;
  table: string;
  numberColumn: string;
  instituteColumn: string;
  /** a GST tax invoice: the whole number must be at most 16 characters (CGST Rules, rule 46(b)) */
  gstInvoice?: boolean;
};

export const SERIES: Record<SeriesKey, SeriesDef> = {
  VISITOR_BADGE: {
    label: 'Front office visitor badge',
    code: 'BADGE',
    yearly: true,
    table: 'front_office_visitor_logs',
    numberColumn: 'badge_number',
    instituteColumn: 'institute_id',
  },
  CANTEEN_ORDER: {
    label: 'Canteen order',
    code: 'SO',
    yearly: true,
    table: 'canteen_orders',
    numberColumn: '"orderNumber"',
    instituteColumn: '"instituteId"',
  },
  SP_PURCHASE_ORDER: {
    label: 'Purchase order',
    code: 'PO',
    yearly: true,
    table: 'sp_purchase_orders',
    numberColumn: 'po_number',
    instituteColumn: 'institute_id',
  },
  SP_GRN: {
    label: 'Goods received note',
    code: 'GRN',
    yearly: true,
    table: 'sp_grns',
    numberColumn: 'grn_number',
    instituteColumn: 'institute_id',
  },
  SP_PURCHASE_INVOICE: {
    label: 'Purchase invoice (our record of a vendor bill)',
    code: 'PI',
    yearly: true,
    table: 'sp_purchase_invoices',
    numberColumn: 'invoice_number',
    instituteColumn: 'institute_id',
  },
  SP_SALES_ORDER: {
    label: 'Sales order',
    code: 'SPSO',
    yearly: true,
    table: 'sp_sales_orders',
    numberColumn: 'so_number',
    instituteColumn: 'institute_id',
  },
  SP_SALES_INVOICE: {
    label: 'Sales invoice',
    code: 'SI',
    yearly: true,
    table: 'sp_sales_invoices',
    numberColumn: 'invoice_number',
    instituteColumn: 'institute_id',
    gstInvoice: true,
  },
  SP_VENDOR: {
    label: 'Vendor code',
    code: 'VN',
    yearly: false,
    table: 'sp_vendors',
    numberColumn: 'vendor_code',
    instituteColumn: 'institute_id',
  },
  SP_CUSTOMER: {
    label: 'Customer code',
    code: 'CN',
    yearly: false,
    table: 'sp_customers',
    numberColumn: 'customer_code',
    instituteColumn: 'institute_id',
  },
  SP_ITEM: {
    label: 'Item code',
    code: 'IT',
    yearly: false,
    table: 'sp_items',
    numberColumn: 'item_code',
    instituteColumn: 'institute_id',
  },
  HOSTEL_GATE_PASS: {
    label: 'Hostel gate pass',
    code: 'HGP',
    yearly: true,
    table: 'hostel_gate_passes',
    numberColumn: 'pass_no',
    instituteColumn: 'institute_id',
  },
  HOSTEL_INVOICE: {
    label: 'Hostel fee invoice',
    code: 'HINV',
    yearly: true,
    table: 'hostel_fee_invoices',
    numberColumn: 'invoice_no',
    instituteColumn: 'institute_id',
  },
  HOSTEL_RECEIPT: {
    label: 'Hostel fee receipt',
    code: 'HRCPT',
    yearly: true,
    table: 'hostel_fee_payments',
    numberColumn: 'receipt_no',
    instituteColumn: 'institute_id',
  },
  ALUMNI_DONATION_RECEIPT: {
    label: 'Alumni donation receipt',
    code: 'ADR',
    yearly: true,
    table: 'alumni_donations',
    numberColumn: 'receipt_number',
    instituteColumn: 'institute_id',
  },
  STAFF_CODE: {
    label: 'Staff code',
    code: 'STF',
    yearly: true,
    table: 'staff_members',
    numberColumn: 'staff_code',
    instituteColumn: 'institute_id',
  },
};

export const isSeriesKey = (v: string): v is SeriesKey =>
  Object.hasOwn(SERIES, v);

/** "2026-27" for 1 Apr 2026 – 31 Mar 2027. `utc` matches each existing service (the shared one used local time). */
export function financialYearOf(date: Date, utc: boolean): string {
  const month = (utc ? date.getUTCMonth() : date.getMonth()) + 1;
  const year = utc ? date.getUTCFullYear() : date.getFullYear();
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}
