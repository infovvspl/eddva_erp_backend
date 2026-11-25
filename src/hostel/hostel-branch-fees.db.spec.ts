import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { AttendanceService } from './attendance/attendance.service';
import { HoActor, platformHoActor } from './common/ho-actor';
import { HostelLookupService } from './common/hostel-lookup.service';
import { HostelNumberingService } from './common/hostel-numbering.service';
import { HostelOccupancyStatsService } from './common/hostel-occupancy-stats.service';
import { DashboardService } from './dashboard/dashboard.service';
import { FeePlansService } from './fees/fee-plans.service';
import { InvoicesService } from './fees/invoices.service';
import { PaymentsService } from './fees/payments.service';
import { MessAttendanceService } from './mess/mess-attendance.service';
import { ReportsService } from './reports/reports.service';

/**
 * Branch-wise Hostel money and numbers (fees, dashboard, reports) against a REAL PostgreSQL. Invoices and payments follow their
 * resident and are posted to the books in that branch; fee plans are institute-wide; the dashboard and every report count only the
 * caller's branches; a closed branch is read-only; the module login is unchanged. OFF unless ERP_TEST_DATABASE_URL is set; refuses
 * anything but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-ho-3';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const ME = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';

suite('hostel fees, dashboard and reports, branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let plans: FeePlansService;
  let invoices: InvoicesService;
  let payments: PaymentsService;
  let dashboard: DashboardService;
  let reports: ReportsService;
  let branchA = '';
  let branchB = '';
  const audit = { log: jest.fn(async () => undefined) };
  const notifications = { notifyGuardian: jest.fn(async () => undefined), notifyStaff: jest.fn(async () => undefined) };
  const autoPosting = { postHostelFeeInvoice: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    const lookup = new HostelLookupService(prisma as never, gate);
    const numbering = new HostelNumberingService(prisma as never);
    const stats = new HostelOccupancyStatsService(prisma as never);
    const attendance = new AttendanceService(prisma as never, lookup, audit as never, notifications as never);
    const mess = new MessAttendanceService(prisma as never, lookup, audit as never);
    plans = new FeePlansService(prisma as never, lookup, audit as never);
    invoices = new InvoicesService(prisma as never, lookup, numbering, audit as never, notifications as never);
    payments = new PaymentsService(prisma as never, lookup, numbering, audit as never, notifications as never, autoPosting as never);
    dashboard = new DashboardService(prisma as never, stats, attendance, mess);
    reports = new ReportsService(prisma as never, stats, attendance);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['hostel_fee_payments', 'hostel_fee_invoices', 'hostel_fee_plans', 'hostel_complaints', 'hostel_room_allotments', 'hostel_residents', 'hostel_number_sequences']) {
      await prisma.$executeRawUnsafe(`DELETE FROM ${t} WHERE institute_id = '${INSTITUTE}'`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id = '${INSTITUTE}')`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id = '${INSTITUTE}'`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Ho Test 3', source: 'PLATFORM', edition: 'SCHOOL' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    autoPosting.postHostelFeeInvoice.mockClear();
  });

  const platformActor = (grants: Grant[], key: string): HoActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'SCHOOL', mods: ['erp.hostel'],
      grants, key, effectiveScope: 'all', branch: null, branches,
    };
    return platformHoActor({ platformAccess: token });
  };
  const K = 'erp.hostel.fee.view';
  const KEYS = ['erp.hostel.fee.view', 'erp.hostel.fee.invoice', 'erp.hostel.fee.record', 'erp.hostel.report.view', 'erp.hostel.dashboard.view', 'erp.hostel.config.view'];
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const OWNER = () => platformActor([grant(['*'], KEYS, 'all')], K);
  const HEAD_A = () => platformActor([grant([PA], KEYS, 'branch')], K);
  const HEAD_B = () => platformActor([grant([PB], KEYS, 'branch')], K);
  const LEGACY = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true } as HoActor;

  const resident = async (branch: string | null, ref: string) =>
    (await prisma.hostelResident.create({ data: { institute_id: INSTITUTE, branch_id: branch, student_ref: ref, student_name: `Student ${ref}`, gender: 'male', guardian_name: 'G', guardian_phone: '9000000001', admitted_on: new Date() } })).resident_id;
  const month = new Date().toISOString().slice(0, 8) + '01';

  async function setup() {
    const plan = await plans.create(OWNER(), { name: 'Double', room_type: 'double', includes_mess: true, amount: 1000, billing_cycle: 'monthly' } as never);
    const ra = await resident(branchA, 'A1');
    const rb = await resident(branchB, 'B1');
    const ia = await invoices.generate(HEAD_A(), { resident_id: ra, fee_plan_id: plan.fee_plan_id, billing_period_start: month } as never);
    const ib = await invoices.generate(HEAD_B(), { resident_id: rb, fee_plan_id: plan.fee_plan_id, billing_period_start: month } as never);
    return { plan, ra, rb, ia, ib };
  }

  it("fee plans are institute-wide; invoices are raised for the caller's own residents and listed per branch; the other branch's invoice is 404", async () => {
    const { plan, rb, ia, ib } = await setup();
    expect((await plans.findAll(HEAD_A().institute_id, {} as never)).data).toHaveLength(1);
    await expect(invoices.generate(HEAD_A(), { resident_id: rb, fee_plan_id: plan.fee_plan_id, billing_period_start: month } as never)).rejects.toMatchObject({ status: 404 });
    expect((await invoices.findAll(HEAD_A(), {} as never)).data.map((i) => i.invoice_id)).toEqual([ia.invoice_id]);
    expect((await invoices.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    expect((await invoices.outstanding(HEAD_B(), {} as never)).data.map((i) => i.invoice_id)).toEqual([ib.invoice_id]);
    await expect(invoices.findOne(HEAD_A(), ib.invoice_id)).rejects.toMatchObject({ status: 404 });
    await expect(invoices.cancel(HEAD_A(), ib.invoice_id, { reason: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(invoices.residentInvoices(HEAD_A(), rb, {} as never)).rejects.toMatchObject({ status: 404 });
  });

  it("payments follow the invoice's resident and are posted to the books in that branch; the other branch's invoice and receipt are 404", async () => {
    const { ia, ib } = await setup();
    const pay = { amount_paid: 400, payment_mode: 'cash' };
    await expect(payments.record(HEAD_A(), ib.invoice_id, pay as never)).rejects.toMatchObject({ status: 404 });
    const pa = await payments.record(HEAD_A(), ia.invoice_id, pay as never);
    expect(autoPosting.postHostelFeeInvoice).toHaveBeenCalledWith(expect.objectContaining({ branchId: branchA }));
    await payments.record(HEAD_B(), ib.invoice_id, pay as never);
    expect((await payments.findAll(HEAD_A(), {} as never)).data).toHaveLength(1);
    expect((await payments.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    const paymentId = pa.payment.payment_id;
    expect((await payments.receipt(HEAD_A(), paymentId)).receipt_no).toBeDefined();
    await expect(payments.receipt(HEAD_B(), paymentId)).rejects.toMatchObject({ status: 404 });
    await expect(payments.forInvoice(HEAD_A(), ib.invoice_id, {} as never)).rejects.toMatchObject({ status: 404 });
  });

  it("the dashboard and the reports count only the caller's branches; the Owner and the module login see all", async () => {
    await setup();
    await resident(branchA, 'A2');
    await prisma.hostelComplaint.create({ data: { institute_id: INSTITUTE, branch_id: branchB, resident_id: null, category: 'other', description: 'x' } as never });
    const occ = (a: HoActor) => dashboard.occupancy(a);
    expect((await occ(HEAD_A())).residents.total_residents).toBe(2);
    expect((await occ(HEAD_B())).residents.total_residents).toBe(1);
    expect((await occ(OWNER())).residents.total_residents).toBe(3);
    expect((await occ(LEGACY)).residents.total_residents).toBe(3);
    expect((await dashboard.fees(HEAD_A())).total_invoices).toBe(1);
    expect((await dashboard.fees(OWNER())).total_invoices).toBe(2);
    expect((await dashboard.complaints(HEAD_A())).open).toBe(0);
    expect((await dashboard.complaints(HEAD_B())).open).toBe(1);
    expect((await dashboard.summary(HEAD_A(), undefined, true)).gate).toBeDefined();
    const run = (a: HoActor, name: string) => reports.run(a, name as never, {} as never);
    expect((await run(HEAD_A(), 'residents')).data).toHaveLength(2);
    expect((await run(OWNER(), 'residents')).data).toHaveLength(3);
    expect((await run(HEAD_B(), 'fee-outstanding')).data).toHaveLength(1);
    expect((await run(HEAD_A(), 'complaints')).data).toHaveLength(0);
    expect((await run(OWNER(), 'complaints')).data).toHaveLength(1);
  });

  it('a closed branch is read-only (422): no invoice, no payment; reads work. The module login is unchanged.', async () => {
    const { plan, ra, ia } = await setup();
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(invoices.generate(HEAD_A(), { resident_id: ra, fee_plan_id: plan.fee_plan_id, billing_period_start: '2099-01-01' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(payments.record(HEAD_A(), ia.invoice_id, { amount_paid: 10, payment_mode: 'cash' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(invoices.cancel(HEAD_A(), ia.invoice_id, { reason: 'x' } as never)).rejects.toMatchObject({ status: 422 });
    expect((await invoices.findOne(HEAD_A(), ia.invoice_id)).invoice_id).toBe(ia.invoice_id);
    expect((await invoices.findAll(LEGACY, {} as never)).data).toHaveLength(2);
    const rl = await resident(null, 'L1');
    const il = await invoices.generate(LEGACY, { resident_id: rl, fee_plan_id: plan.fee_plan_id, billing_period_start: month } as never);
    await payments.record(LEGACY, il.invoice_id, { amount_paid: 10, payment_mode: 'cash' } as never);
    expect(autoPosting.postHostelFeeInvoice).toHaveBeenLastCalledWith(expect.objectContaining({ branchId: null }));
  });
});
