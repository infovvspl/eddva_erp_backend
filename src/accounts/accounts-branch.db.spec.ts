import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { AccActor, platformAccActor } from './common/acc-actor';
import { AccountsDashboardService } from './dashboard/accounts-dashboard.service';
import { FinancialYearsService } from './financial-years/financial-years.service';
import { LedgerAccountsService } from './ledger-accounts/ledger-accounts.service';
import { LedgerService } from './ledger/ledger.service';
import { VouchersService } from './vouchers/vouchers.service';

/**
 * Branch-wise Accounts against a REAL PostgreSQL. A voucher belongs to one branch; a branch user sees and changes only their branch's
 * vouchers; every report (ledger, day book, cash book, trial balance, balance sheet, income and expenditure) and the dashboard count only
 * the caller's branches and start a branch's books from zero (an account's opening balance belongs to the institute); the Owner (the whole
 * institute) sees all, opening balances included; a closed branch is read-only; the module login is unchanged. OFF unless
 * ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-acc-1';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const ME = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';

suite('accounts, branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let vouchers: VouchersService;
  let ledger: LedgerService;
  let dashboard: AccountsDashboardService;
  let branchA = '';
  let branchB = '';
  let fyId = '';
  let cashId = '';
  let incomeId = '';
  const audit = { log: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    const ledgerAccounts = new LedgerAccountsService(prisma as never, audit as never);
    const years = new FinancialYearsService(prisma as never, audit as never);
    vouchers = new VouchersService(prisma as never, audit as never, ledgerAccounts, years, gate);
    ledger = new LedgerService(prisma as never);
    dashboard = new AccountsDashboardService(prisma as never);
    for (const [code, name, prefix] of [['JOURNAL', 'Journal', 'JV'], ['RECEIPT', 'Receipt', 'RV'], ['PAYMENT', 'Payment', 'PV']]) {
      await prisma.voucherType.upsert({ where: { code }, update: {}, create: { code, name, prefix } });
    }
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    const ids = (await prisma.voucher.findMany({ where: { instituteId: INSTITUTE }, select: { id: true } })).map((v) => v.id);
    if (ids.length) {
      await prisma.voucherEntry.deleteMany({ where: { voucherId: { in: ids } } });
      await prisma.voucher.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.voucherNumberSequence.deleteMany({ where: { fyId: { in: (await prisma.financialYear.findMany({ where: { instituteId: INSTITUTE }, select: { id: true } })).map((f) => f.id) } } });
    await prisma.ledgerAccount.deleteMany({ where: { instituteId: INSTITUTE } });
    await prisma.accountGroup.deleteMany({ where: { instituteId: INSTITUTE } });
    await prisma.financialYear.deleteMany({ where: { instituteId: INSTITUTE } });
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id = '${INSTITUTE}')`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id = '${INSTITUTE}'`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Acc Test', source: 'PLATFORM', edition: 'COACHING' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    const assets = await prisma.accountGroup.create({ data: { instituteId: INSTITUTE, groupName: 'Assets', nature: 'ASSET' } });
    const incomeGroup = await prisma.accountGroup.create({ data: { instituteId: INSTITUTE, groupName: 'Income', nature: 'INCOME' } });
    // the institute's own opening balance on cash: 1000 debit. It belongs to the institute, not to a branch.
    cashId = (await prisma.ledgerAccount.create({ data: { instituteId: INSTITUTE, accountCode: '1001', accountName: 'Cash', groupId: assets.id, openingBalance: 1000, openingBalanceType: 'DEBIT', isCashAccount: true } })).id;
    incomeId = (await prisma.ledgerAccount.create({ data: { instituteId: INSTITUTE, accountCode: '4001', accountName: 'Fee income', groupId: incomeGroup.id } })).id;
    const year = new Date().getFullYear();
    fyId = (await prisma.financialYear.create({ data: { instituteId: INSTITUTE, fyLabel: `FY ${year}`, startDate: new Date(`${year}-01-01`), endDate: new Date(`${year}-12-31`), status: 'OPEN' } })).id;
    audit.log.mockClear();
  });

  const platformActor = (grants: Grant[], key: string): AccActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'COACHING', mods: ['erp.accounts'],
      grants, key, effectiveScope: 'all', branch: null, branches,
    };
    return platformAccActor({ platformAccess: token });
  };
  const K = 'erp.accounts.voucher.view';
  const KEYS = ['erp.accounts.voucher.view', 'erp.accounts.voucher.manage', 'erp.accounts.voucher.post', 'erp.accounts.voucher.cancel', 'erp.accounts.report.view', 'erp.accounts.dashboard.view'];
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const OWNER = () => platformActor([grant(['*'], KEYS, 'all')], K);
  const HEAD_A = () => platformActor([grant([PA], KEYS, 'branch')], K);
  const HEAD_B = () => platformActor([grant([PB], KEYS, 'branch')], K);
  const LEGACY = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true } as AccActor;

  const today = () => new Date().toISOString().slice(0, 10);
  const receipt = (actor: AccActor, amount: number) => vouchers.create({ voucherTypeCode: 'RECEIPT', fyId, voucherDate: today(), narration: `fee ${amount}`, entries: [{ accountId: cashId, debitAmount: amount }, { accountId: incomeId, creditAmount: amount }] } as never, actor);
  const posted = async (actor: AccActor, amount: number) => {
    const v = await receipt(actor, amount);
    await vouchers.post(v.id, actor);
    return v;
  };
  const range = () => [new Date(`${new Date().getFullYear()}-01-01`), new Date(`${new Date().getFullYear()}-12-31`)] as const;
  const cashRow = (tb: { rows: Array<{ accountCode: string; debit: number; credit: number }> }) => tb.rows.find((r) => r.accountCode === '1001')!;

  it("vouchers: filed in the caller's branch, listed and opened per branch, the Owner sees all; another branch's is 404 to open, edit, post and cancel", async () => {
    const va = await receipt(HEAD_A(), 500);
    const vb = await receipt(HEAD_B(), 300);
    expect([va.branchId, vb.branchId]).toEqual([branchA, branchB]);
    expect((await vouchers.findAll(HEAD_A())).data.map((v) => v.id)).toEqual([va.id]);
    expect((await vouchers.findAll(OWNER())).data).toHaveLength(2);
    await expect(vouchers.findOne(vb.id, HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(vouchers.update(vb.id, { narration: 'x' } as never, HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(vouchers.post(vb.id, HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(vouchers.cancel(vb.id, { reason: 'x' } as never, HEAD_A())).rejects.toMatchObject({ status: 404 });
    expect((await vouchers.post(va.id, HEAD_A())).status).toBe('POSTED');
    expect((await prisma.voucher.findUniqueOrThrow({ where: { id: vb.id } })).status).toBe('DRAFT');
  });

  it("reversing a posted voucher keeps the reversal in the voucher's branch", async () => {
    const va = await posted(HEAD_A(), 500);
    const reversal = await vouchers.cancel(va.id, { reason: 'wrong entry' } as never, HEAD_A());
    expect(reversal.branchId).toBe(branchA);
  });

  it("reports count only the caller's branches and start a branch's books from zero; the Owner includes the institute's opening balance", async () => {
    await posted(HEAD_A(), 500);
    await posted(HEAD_B(), 300);
    const fy = fyId;
    // trial balance: cash is 500 for A (no opening balance), 300 for B, and 1000 + 500 + 300 for the Owner and the module login
    expect(cashRow(await ledger.trialBalance(fy, HEAD_A())).debit).toBe(500);
    expect(cashRow(await ledger.trialBalance(fy, HEAD_B())).debit).toBe(300);
    expect(cashRow(await ledger.trialBalance(fy, OWNER())).debit).toBe(1800);
    expect(cashRow(await ledger.trialBalance(fy, LEGACY)).debit).toBe(1800);
    const tbA = await ledger.trialBalance(fy, HEAD_A());
    expect(tbA.isBalanced).toBe(true);
    const [from, to] = range();
    expect((await ledger.dayBook(from, to, HEAD_A())).map((v) => Number(v.totalDebit))).toEqual([500]);
    expect((await ledger.dayBook(from, to, OWNER())).length).toBe(2);
    const gl = await ledger.generalLedger(cashId, from, to, HEAD_A());
    expect(gl.openingBalance.amount).toBe(0);
    expect(gl.closingBalance.amount).toBe(500);
    expect((await ledger.generalLedger(cashId, from, to, OWNER())).closingBalance.amount).toBe(1800);
    expect((await ledger.cashBook(from, to, HEAD_B())).closingBalance.amount).toBe(300);
    expect((await ledger.incomeExpenditure(from, to, HEAD_A())).totalIncome).toBe(500);
    expect((await ledger.incomeExpenditure(from, to, OWNER())).totalIncome).toBe(800);
    const bsA = await ledger.balanceSheet(to, HEAD_A());
    expect(bsA.isBalanced).toBe(true);
    expect(bsA.totals.assets).toBe(500);
  });

  it('a branch with no vouchers has empty books (never another branch\'s)', async () => {
    await posted(HEAD_A(), 500);
    const [from, to] = range();
    expect((await ledger.dayBook(from, to, HEAD_B()))).toEqual([]);
    expect(cashRow(await ledger.trialBalance(fyId, HEAD_B())).debit).toBe(0);
  });

  it("auto-posted vouchers (fees, admission) land in the source record's branch, once per source record", async () => {
    const params = { voucherTypeCode: 'RECEIPT' as const, voucherDate: new Date(), entries: [{ accountId: cashId, debitAmount: 200 }, { accountId: incomeId, creditAmount: 200 }], sourceModule: 'TEST', sourceReferenceId: 'r-1', instituteId: INSTITUTE, userId: 'u', branchId: branchB };
    const first = await vouchers.createAndPostAuto(params);
    const again = await vouchers.createAndPostAuto(params);
    expect(again.id).toBe(first.id);
    expect(first.branchId).toBe(branchB);
    expect((await vouchers.findAll(HEAD_B())).data.map((v) => v.id)).toEqual([first.id]);
    expect((await vouchers.findAll(HEAD_A())).data).toEqual([]);
    const whole = await vouchers.createAndPostAuto({ ...params, sourceReferenceId: 'r-2', branchId: undefined });
    expect(whole.branchId).toBeNull();
    expect((await vouchers.findAll(HEAD_B())).data).toHaveLength(1); // a whole-institute voucher is not a branch's
    expect((await vouchers.findAll(OWNER())).data).toHaveLength(2);
  });

  it('the dashboard counts only the caller\'s branches; its cash balance has no opening balance for a branch', async () => {
    await posted(HEAD_A(), 500);
    await receipt(HEAD_A(), 50); // a draft
    await posted(HEAD_B(), 300);
    const a = await dashboard.getSummary(HEAD_A());
    expect(a.totals).toMatchObject({ draft_vouchers: 1, posted_this_month: 1, cash_balance: 500 });
    const o = await dashboard.getSummary(OWNER());
    expect(o.totals).toMatchObject({ draft_vouchers: 1, posted_this_month: 2, cash_balance: 1800 });
    expect(a.recent_vouchers).toHaveLength(2);
  });

  it('a closed branch is read-only (422): no new voucher, no posting a draft; reads still work. The module login is unchanged.', async () => {
    const draft = await receipt(HEAD_A(), 500);
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(receipt(HEAD_A(), 10)).rejects.toMatchObject({ status: 422 });
    await expect(vouchers.post(draft.id, HEAD_A())).rejects.toMatchObject({ status: 422 });
    expect((await vouchers.findOne(draft.id, HEAD_A())).id).toBe(draft.id);
    const legacyVoucher = await receipt(LEGACY, 20);
    expect(legacyVoucher.branchId).toBeNull();
    expect((await vouchers.findAll(LEGACY)).data).toHaveLength(2);
  });
});
