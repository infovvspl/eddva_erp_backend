# Document numbers in the EDDVA ERP: for the accountant to confirm

*Written 19 Nov 2026 with the change `fix/erp-document-numbering`. Please read sections 1 to 4 and answer the questions in section 5.*

## 1. What was wrong

Until now, each kind of document (sales invoice, purchase order, receipt and so on) had **one counter shared by every institute** using the ERP.

So when institute A issued sales invoice 41, the next invoice anywhere was 42, even if institute B issued it. Each institute's own numbers therefore had gaps that had nothing to do with its own business. For example, A had SI/2026-27/00005, then 00019, then 00042. A number also hinted at how many documents other institutes had issued.

## 2. What changes

**Each institute now has its own counter for each kind of document, restarting every financial year (1 April to 31 March).**

| | Before | From this change |
|---|---|---|
| Counter | One for all institutes | One per institute, per document kind, per financial year |
| Format | `SI/2026-27/00043` | **The same format**: `SI/2026-27/00043` |
| New financial year | Starts at 00001 | Starts at 00001, for each institute separately |
| Two documents saved at the same moment | Different numbers | Different numbers (tested: 80 invoices saved at the same moment, no duplicate, no gap) |
| A save that fails | The number was given back | The number is given back; the next document gets it (unchanged, tested) |

**Numbers already issued never change.** Nothing in existing invoices, receipts or reports is renumbered.

**How each institute's counter carries on this year (2026-27).** The first number after the change is the institute's own highest existing number for this year, plus one.

Example: institute A's sales invoices this year are SI/2026-27/00005, 00019 and 00042. Its next invoice is **SI/2026-27/00043**, then 00044, and so on, with no more gaps. The gaps before the change (00006 to 00018, 00020 to 00041) stay as they are; they were caused by the shared counter (see question 2).

Two institutes can now have the same number, for example both have SI/2026-27/00043. That's expected: a number is unique **within an institute** (the database enforces this), and each institute has its own GSTIN and its own series.

## 3. The formats

| Document | Format (unchanged) | Restarts each financial year? |
|---|---|---|
| Sales invoice | `SI/2026-27/00001` (16 characters) | Yes |
| Sales order | `SPSO/2026-27/00001` | Yes |
| Purchase order | `PO/2026-27/00001` | Yes |
| Goods received note | `GRN/2026-27/00001` | Yes |
| Purchase invoice (our record of a vendor's bill) | `PI/2026-27/00001` | Yes |
| Hostel fee invoice | `HINV/2026-27/00001` (18 characters, see question 3) | Yes |
| Hostel fee receipt | `HRCPT/2026-27/00001` (19 characters) | Yes |
| Hostel gate pass | `HGP/2026-27/00001` | Yes |
| Alumni donation receipt | `ADR/2026-27/00001` | Yes |
| Canteen order | `SO/2026-27/00001` | Yes |
| Visitor badge | `BADGE/2026-27/00001` | Yes |
| Staff code | `STF/2026-27/00001` | Yes |
| Customer / vendor / item code | `CN/00001`, `VN/00001`, `IT/00001` | **No**: a code never resets |

**Optional institute prefix.** An institute can put its own short prefix on any yearly document, in place of the standard letters. For example, with `EDN` and 4 digits: **`EDN/2026-27/0001`**.
- The counter is not affected: if the last invoice was SI/2026-27/00043, the next one is EDN/2026-27/0044.
- Prefixes may use capital letters, digits and "-", 1 to 10 characters.
- **For sales invoices the whole number must be at most 16 characters** (CGST Rules, rule 46(b)). The system refuses a prefix that would break this: `EDN` with 4 digits is 16 characters and allowed; `EDN` with 5 digits is 17 and refused.
- Today the prefix is set by EDDVA on request (command `document-numbering set-prefix`). A screen for it can come later.

## 4. What is NOT changed yet

1. **Admission numbers** (application, hall ticket, admission fee receipt, enrolment) still use one counter for all institutes. Their numbers are required to be unique across all institutes, and three of their tables don't record the institute directly. Changing them needs a separate database change first. It is planned as a follow-up.
2. **Student fee receipts** (`FEE/2026/00001`) were already counted per institute, but by **calendar year**, not financial year. They are left as they are until you answer question 4.
3. **Accounts vouchers** (journal, payment, receipt, contra) were already counted per institute and per financial year by the Accounts module. Unchanged.

## 5. Questions for the accountant

1. **Format.** Is `SI/2026-27/00043` (and the other formats in section 3) acceptable? Should any institute use its own prefix (`EDN/2026-27/0001` style), and with how many digits?
2. **The gaps before this change.** In 2026-27 each institute's earlier numbers have gaps caused by the shared counter. Is a short note in the books enough ("numbers before <date> were issued from a shared series; gaps are not missing documents"), or do you need a list of each institute's numbers issued before the change? We can produce that list.
3. **Hostel fee invoices and receipts.** Their numbers are 18 and 19 characters. If hostel fees are billed on GST tax invoices, the 16-character limit applies. Should we shorten them, for example `HI/2026-27/00001`?
4. **Student fee receipts.** Should they move from calendar year (`FEE/2026/00001`) to financial year (`FEE/2026-27/00001`)? If yes, from which date? We suggest 1 April 2027, so this year's series isn't split.
5. **Cancelled documents.** A saved document that is later cancelled keeps its number; the number is not reused. Please confirm that's what you want.

## For developers

- Code: `src/numbering/`:
  - `document-series.ts`: the 15 document kinds and where their numbers live;
  - `institute-sequence.ts`: the counter;
  - `document-formats.ts`: prefixes and the GST limit.
- Tables (new, expand-only migration `20261119130000_institute_document_sequences`): `institute_document_sequences`, `institute_document_formats`. The old `number_sequences` and `hostel_/alumni_/staff_number_sequences` are kept but no longer written.
- Commands:
  - `npm run document-numbering -- show --institute <id>`
  - `npm run document-numbering -- set-prefix --institute <id> --type SP_SALES_INVOICE --prefix EDN --width 4`
  - `npm run document-numbering -- clear-prefix --institute <id> --type SP_SALES_INVOICE`
- Tests:
  - `src/numbering/institute-numbering.db.spec.ts` uses a real PostgreSQL. It needs `ERP_TEST_DATABASE_URL`, a local `*_test` database; add `?connection_limit=25` for the concurrency case.
  - `src/numbering/document-formats.spec.ts` needs no database.
