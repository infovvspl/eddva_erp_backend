/**
 * One-off backfill: posts historical sales invoices, purchase invoices,
 * hostel/admission fee payments, and library fine payments to the Accounts
 * ledger for institutes where those records were created directly via
 * `prisma.<model>.create()` in the seed-data scripts — which never calls
 * AutoPostingService, unlike the real application code paths.
 *
 * Safe to re-run: AutoPostingService.createAndPostAuto() is already
 * idempotent (keyed on instituteId + sourceModule + sourceReferenceId), so
 * anything already posted is skipped automatically.
 *
 * Run with: npx ts-node prisma/backfill/retroactive-ledger-postings.ts
 */
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaModule } from '../../src/prisma/prisma.module';
import { AuditModule } from '../../src/audit/audit.module';
import { AccountsCoreModule } from '../../src/accounts/accounts-core.module';
import { AutoPostingService } from '../../src/accounts/auto-posting/auto-posting.service';
import { PrismaService } from '../../src/prisma/prisma.service';

@Module({ imports: [PrismaModule, AuditModule, AccountsCoreModule] })
class BackfillModule {}

async function main() {
  const app = await NestFactory.createApplicationContext(BackfillModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);
  const autoPosting = app.get(AutoPostingService);

  const instituteRows = await prisma.accountMapping.findMany({
    select: { instituteId: true },
    distinct: ['instituteId'],
  });
  const institutes = instituteRows
    .map((r) => r.instituteId)
    .filter((id): id is string => !!id)
    .map((instituteId) => ({ instituteId }));

  const summary: Record<string, { attempted: number; posted: number }> = {};
  const bump = (key: string, posted: boolean) => {
    summary[key] ??= { attempted: 0, posted: 0 };
    summary[key].attempted += 1;
    if (posted) summary[key].posted += 1;
  };

  for (const { instituteId } of institutes) {
    const admin = await prisma.user.findFirst({
      where: { instituteId, role: { roleName: { in: ['INSTITUTE_ADMIN', 'Institute Administrator'] } } },
      select: { id: true },
    });
    if (!admin) {
      console.log(`[${instituteId}] no institute admin found, skipping`);
      continue;
    }
    const userId = admin.id;

    const salesInvoices = await prisma.spSalesInvoice.findMany({
      where: { institute_id: instituteId, status: 'POSTED' },
    });
    for (const inv of salesInvoices) {
      const before = await prisma.voucher.count({ where: { instituteId, sourceModule: 'SALES_INVOICE', sourceReferenceId: String(inv.si_id) } });
      const result = await autoPosting.postSalesInvoice({
        instituteId,
        invoiceId: String(inv.si_id),
        invoiceNumber: inv.invoice_number,
        invoiceDate: inv.invoice_date,
        grandTotal: Number(inv.grand_total),
        userId,
      });
      bump('sales_invoices', before === 0 && result !== null);
    }

    const purchaseInvoices = await prisma.spPurchaseInvoice.findMany({
      where: { institute_id: instituteId, status: 'POSTED' },
    });
    for (const inv of purchaseInvoices) {
      const before = await prisma.voucher.count({ where: { instituteId, sourceModule: 'PURCHASE_INVOICE', sourceReferenceId: String(inv.pi_id) } });
      const result = await autoPosting.postPurchaseInvoice({
        instituteId,
        invoiceId: String(inv.pi_id),
        invoiceNumber: inv.invoice_number,
        invoiceDate: inv.invoice_date,
        grandTotal: Number(inv.grand_total),
        userId,
      });
      bump('purchase_invoices', before === 0 && result !== null);
    }

    const hostelPayments = await prisma.hostelFeePayment.findMany({
      where: { institute_id: instituteId },
    });
    for (const p of hostelPayments) {
      const before = await prisma.voucher.count({ where: { instituteId, sourceModule: 'HOSTEL_FEE_PAYMENT', sourceReferenceId: String(p.payment_id) } });
      const result = await autoPosting.postHostelFeeInvoice({
        instituteId,
        paymentId: p.payment_id,
        invoiceId: p.invoice_id,
        paymentDate: p.payment_date,
        amountPaid: Number(p.amount_paid),
        userId,
      });
      bump('hostel_fee_payments', before === 0 && result !== null);
    }

    const salesReceipts = await prisma.spSalesReceipt.findMany({
      where: { institute_id: instituteId },
      include: { invoice: { select: { invoice_number: true } } },
    });
    for (const r of salesReceipts) {
      const before = await prisma.voucher.count({ where: { instituteId, sourceModule: 'SALES_RECEIPT', sourceReferenceId: String(r.receipt_id) } });
      const result = await autoPosting.postSalesReceipt({
        instituteId,
        receiptId: r.receipt_id,
        invoiceId: r.si_id,
        invoiceNumber: r.invoice.invoice_number,
        receiptDate: r.receipt_date,
        amount: Number(r.amount),
        userId,
      });
      bump('sales_receipts', before === 0 && result !== null);
    }

    const purchasePayments = await prisma.spPurchasePayment.findMany({
      where: { institute_id: instituteId },
      include: { invoice: { select: { invoice_number: true } } },
    });
    for (const p of purchasePayments) {
      const before = await prisma.voucher.count({ where: { instituteId, sourceModule: 'PURCHASE_PAYMENT', sourceReferenceId: String(p.payment_id) } });
      const result = await autoPosting.postPurchasePayment({
        instituteId,
        paymentId: p.payment_id,
        invoiceId: p.pi_id,
        invoiceNumber: p.invoice.invoice_number,
        paymentDate: p.payment_date,
        amount: Number(p.amount),
        userId,
      });
      bump('purchase_payments', before === 0 && result !== null);
    }

    const admissionPayments = await prisma.admissionPayment.findMany({
      where: { application: { institute_id: instituteId } },
    });
    for (const p of admissionPayments) {
      const before = await prisma.voucher.count({ where: { instituteId, sourceModule: 'ADMISSION_FEE_PAYMENT', sourceReferenceId: String(p.payment_id) } });
      const result = await autoPosting.postAdmissionFee({
        instituteId,
        paymentId: p.payment_id,
        applicationId: p.application_id,
        paymentDate: p.payment_date,
        amountPaid: Number(p.amount_paid),
        userId,
      });
      bump('admission_fee_payments', before === 0 && result !== null);
    }

    const libraryFinePayments = await prisma.libFinePayment.findMany({
      where: { fine: { institute_id: instituteId } },
    });
    for (const p of libraryFinePayments) {
      const before = await prisma.voucher.count({ where: { instituteId, sourceModule: 'LIBRARY_FINE_PAYMENT', sourceReferenceId: String(p.payment_id) } });
      const result = await autoPosting.postLibraryFine({
        instituteId,
        paymentId: p.payment_id,
        fineId: p.fine_id,
        paymentDate: p.payment_date,
        amountPaid: Number(p.amount_paid),
        userId,
      });
      bump('library_fine_payments', before === 0 && result !== null);
    }

    console.log(`[${instituteId}] done`);
  }

  console.log('\n=== Backfill summary (attempted / newly posted) ===');
  for (const [key, { attempted, posted }] of Object.entries(summary)) {
    console.log(`${key}: ${attempted} attempted, ${posted} newly posted`);
  }

  await app.close();
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
