jest.mock('puppeteer', () => ({ launch: jest.fn() }));
import { prefixFormatsFor } from '../numbering/document-formats';
import { PdfService } from './pdf.service';

/** B10: the invoice letterhead is the institute's: its own GSTIN, or no GSTIN line; never a hard-coded one. */
describe('B10 invoice issuer', () => {
  function html(issuer?: { name: string | null; gstin: string | null }): Promise<string> {
    const svc = new PdfService();
    let captured = '';
    const page = {
      setContent: jest.fn(async (h: string) => void (captured = h)),
      pdf: jest.fn(async () => Buffer.from('%PDF')),
      close: jest.fn(async () => undefined),
    };
    (svc as unknown as { getBrowser: () => Promise<unknown> }).getBrowser = async () => ({ newPage: async () => page });
    const invoice = { invoiceNumber: 'TC2/2026-27/0001', status: 'DRAFT', invoiceDate: '2026-11-23', dueDate: '2026-12-23', items: [], customer: { customerName: 'A <b>Parent</b>' } };
    return svc.generateInvoicePdf('SALES', invoice, issuer).then(() => captured);
  }

  it('prints the institute name and its own GSTIN', async () => {
    const h = await html({ name: 'Test Coaching Two', gstin: '21ABCDE1234F1Z5' });
    expect(h).toContain('GSTIN: 21ABCDE1234F1Z5');
    expect(h).toContain('For Test Coaching Two');
    expect(h).not.toContain('27EDDVA0000A1Z9');
    expect(h).not.toContain('billing@eddva.com');
  });

  it('without a GSTIN, no GSTIN line for the issuer at all (the customer line is separate)', async () => {
    const h = await html({ name: 'Test Coaching Two', gstin: null });
    expect(h).not.toContain('data-issuer-gstin');
    expect(h).not.toContain('27EDDVA0000A1Z9');
  });

  it('escapes the institute name', async () => {
    const h = await html({ name: 'A&B <Academy>', gstin: null });
    expect(h).toContain('A&amp;B &lt;Academy&gt;');
  });
});

describe('B10 prefixFormatsFor (document prefix from the institute code)', () => {
  it('every yearly series gets the code; a GST invoice keeps within 16 characters', () => {
    const f = prefixFormatsFor('TC2');
    expect(f.find((x) => x.series === 'SP_SALES_INVOICE')).toEqual({ series: 'SP_SALES_INVOICE', prefix: 'TC2', width: 4 });
    expect(f.find((x) => x.series === 'SP_GRN')).toEqual({ series: 'SP_GRN', prefix: 'TC2', width: 5 });
    expect(f.some((x) => x.series === 'SP_VENDOR')).toBe(false); // never resets: no prefix
  });

  it('a 6-character code is too long for a GST invoice: that series keeps the standard prefix', () => {
    const f = prefixFormatsFor('ABCDEF');
    expect(f.some((x) => x.series === 'SP_SALES_INVOICE')).toBe(false);
    expect(f.find((x) => x.series === 'SP_GRN')?.prefix).toBe('ABCDEF');
  });
});
