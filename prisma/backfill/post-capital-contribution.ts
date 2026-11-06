/**
 * One-off: posts an opening Capital Contribution voucher for the demo
 * institute, dated to the start of FY 2026-27, so Cash in Hand isn't left
 * permanently negative with no funding source — see the dated follow-up
 * discussed with the user. Uses the same createAndPostAuto() path every
 * other voucher in this ledger went through, so there's a normal dated,
 * referenced voucher behind the entry rather than a silent balance edit.
 *
 * Run with: npx ts-node prisma/backfill/post-capital-contribution.ts
 */
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaModule } from '../../src/prisma/prisma.module';
import { AuditModule } from '../../src/audit/audit.module';
import { AccountsCoreModule } from '../../src/accounts/accounts-core.module';
import { VouchersService } from '../../src/accounts/vouchers/vouchers.service';
import { AccountMappingsService } from '../../src/accounts/account-mappings/account-mappings.service';
import { PrismaService } from '../../src/prisma/prisma.service';

const INSTITUTE_ID = 'c259cd4e-b018-45e2-8e46-52a497ca49a1';
const AMOUNT = 20000000; // ₹2,00,00,000

@Module({ imports: [PrismaModule, AuditModule, AccountsCoreModule] })
class CapitalContributionModule {}

async function main() {
  const app = await NestFactory.createApplicationContext(CapitalContributionModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);
  const vouchers = app.get(VouchersService);
  const accountMappings = app.get(AccountMappingsService);

  const admin = await prisma.user.findFirst({
    where: { instituteId: INSTITUTE_ID, role: { roleName: { in: ['INSTITUTE_ADMIN', 'Institute Administrator'] } } },
    select: { id: true },
  });
  if (!admin) throw new Error('No institute admin found');

  const cashAccountId = await accountMappings.resolve('CASH', INSTITUTE_ID);
  const capitalAccount = await prisma.ledgerAccount.findFirst({ where: { instituteId: INSTITUTE_ID, accountCode: 'CAP-001' } });
  if (!capitalAccount) throw new Error('CAP-001 not found — create it first');

  const result = await vouchers.createAndPostAuto({
    voucherTypeCode: 'JOURNAL',
    voucherDate: new Date('2026-04-01'),
    narration: 'Opening capital contribution — funds Cash in Hand at the start of FY 2026-27',
    referenceNo: 'CAPITAL-CONTRIBUTION-FY2026-27',
    entries: [
      { accountId: cashAccountId, debitAmount: AMOUNT, creditAmount: 0 },
      { accountId: capitalAccount.id, debitAmount: 0, creditAmount: AMOUNT },
    ],
    sourceModule: 'CAPITAL_CONTRIBUTION',
    sourceReferenceId: 'INITIAL-FUNDING-FY2026-27',
    instituteId: INSTITUTE_ID,
    userId: admin.id,
  });

  console.log('Posted:', result.voucherNumber, result.id);
  await app.close();
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
