import { PrismaClient } from '@prisma/client';
import { BranchFiguresService, LmsFiguresKeyGuard } from './branch-figures';

describe('the key on the figures route', () => {
  const ctx = (key?: string) => ({ switchToHttp: () => ({ getRequest: () => ({ headers: key ? { 'x-lms-figures-key': key } : {} }) }) }) as never;
  const guard = new LmsFiguresKeyGuard();
  afterEach(() => {
    delete process.env.ERP_LMS_FIGURES;
    delete process.env.ERP_LMS_FIGURES_KEY;
  });

  it('does not exist while off, and lets in only the configured key', () => {
    expect(() => guard.canActivate(ctx('k'))).toThrow('Cannot POST');
    process.env.ERP_LMS_FIGURES = 'true';
    expect(() => guard.canActivate(ctx('k'))).toThrow('Invalid service key'); // no key configured
    process.env.ERP_LMS_FIGURES_KEY = 'secret-1';
    expect(() => guard.canActivate(ctx())).toThrow('Invalid service key');
    expect(() => guard.canActivate(ctx('wrong'))).toThrow('Invalid service key');
    expect(guard.canActivate(ctx('secret-1'))).toBe(true);
  });
});

/** Against a REAL PostgreSQL with the migrations applied. OFF unless ERP_TEST_DATABASE_URL is a LOCAL database. */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INST = 'figures-spec';
const OTHER = 'figures-spec-other';
const PT = '75000000-0000-4000-8000-000000000001';
const PA = '75000000-0000-4000-8000-00000000000a';
const NOW = new Date('2027-05-10T08:00:00Z');

suite('branch figures for the LMS (real PostgreSQL)', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    if (!['127.0.0.1', 'localhost', '::1'].includes(new URL(url!).hostname)) throw new Error('ERP_TEST_DATABASE_URL must be LOCAL');
    prisma = new PrismaClient({ datasourceUrl: url });
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INST, platform_tenant_id: PT, name: 'Figures', source: 'PLATFORM', edition: 'COACHING' } });
    const a = await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'A', code: 'A' } });

    const mark = async (institute: string, erpBranch: string | null, statuses: ('present' | 'absent' | 'half_day' | 'leave')[], day = '2027-05-09') => {
      const branch = await prisma.attendanceBranch.create({ data: { institute_id: institute, name: `${erpBranch}-${day}`, code: `${erpBranch ? 'A' : 'N'}${day.slice(5)}`, erp_branch_id: erpBranch } });
      const klass = await prisma.attendanceClass.create({ data: { institute_id: institute, branch_id: branch.branch_id, name: '10', academic_year: '2027' } });
      const section = await prisma.attendanceSection.create({ data: { institute_id: institute, class_id: klass.class_id, name: 'A' } });
      for (const [i, status] of statuses.entries()) {
        const key = `${institute}-${branch.branch_id}-${i}`;
        const s = await prisma.attendanceStudent.create({ data: { institute_id: institute, section_id: section.section_id, admission_no: key, name: key, qr_token: key } });
        await prisma.attendanceStudentRecord.create({ data: { institute_id: institute, student_id: s.student_id, section_id: section.section_id, attendance_date: new Date(day), status } });
      }
    };
    await mark(INST, a.id, ['present', 'present', 'absent', 'half_day', 'leave']);
    await mark(INST, null, ['present']);
    await mark(INST, a.id.replace(/.$/, 'z'), ['absent'], '2027-01-02'); // outside the window
    await mark(OTHER, a.id, ['absent', 'absent'], '2027-05-08'); // another institute

    const sale = async (institute: string, no: string, amount: number, status: 'active' | 'cancelled' = 'active') => {
      const crm = (await prisma.crmBranch.findFirst({ where: { institute_id: institute, erp_branch_id: a.id } }))
        ?? (await prisma.crmBranch.create({ data: { institute_id: institute, name: 'A', code: 'A', erp_branch_id: a.id } }));
      const customer = await prisma.crmCustomer.create({ data: { institute_id: institute, customer_no: no, name: no, created_by: 'u' } });
      await prisma.crmSale.create({ data: { institute_id: institute, sale_no: no, customer_id: customer.customer_id, branch_id: crm.branch_id, user_id: 'u', user_name: 'u', amount, sale_date: new Date('2027-05-01'), status, created_by: 'u', ...(status === 'cancelled' ? { cancelled_at: NOW, cancel_reason: 'test' } : {}) } });
    };
    await sale(INST, 'S1', 1000);
    await sale(INST, 'S2', 500, 'cancelled');
    await sale(OTHER, 'S3', 9999);

    const session = await prisma.admissionAcademicSession.create({ data: { institute_id: INST, name: '2027', start_date: new Date('2027-04-01'), end_date: new Date('2028-03-31'), status: 'active' } });
    const program = await prisma.admissionProgram.create({ data: { institute_id: INST, name: '10', level: '10', total_seats: 50 } });
    const applicant = await prisma.admissionApplicant.create({ data: { institute_id: INST, branch_id: a.id, name: 'x', phone: '9000000000' } });
    const application = await prisma.admissionApplication.create({ data: { institute_id: INST, branch_id: a.id, applicant_id: applicant.applicant_id, session_id: session.session_id, program_id: program.program_id, application_number: 'FIG-1', application_date: NOW } });
    const confirmation = await prisma.admissionConfirmation.create({ data: { application_id: application.application_id, enrollment_number: 'FIG-E1', confirmed_by: 'u', confirmed_date: NOW } });
    const category = await prisma.studentFeeCategory.create({ data: { institute_id: INST, name: 'Tuition', code: 'T' } });
    const charge = await prisma.studentFeeCharge.create({ data: { institute_id: INST, confirmation_id: confirmation.confirmation_id, session_id: session.session_id, category_id: category.category_id, source_key: 'k', label: 'Term', amount: 800, due_date: new Date('2027-06-01') } });
    const payment = await prisma.studentFeePayment.create({ data: { institute_id: INST, confirmation_id: confirmation.confirmation_id, receipt_number: 'FIG-R1', amount: 300, payment_date: NOW, mode: 'cash' } });
    await prisma.studentFeeAllocation.create({ data: { institute_id: INST, charge_id: charge.charge_id, payment_id: payment.payment_id, amount: 300 } });
  });
  afterAll(async () => {
    await prisma?.$disconnect(); // the database is temporary and dropped afterwards
  });

  it("totals one institute's branches, nothing of another's", async () => {
    const res = await new BranchFiguresService(prisma as never).read({ platformTenantId: PT, days: 30 }, NOW);
    const byBranch = Object.fromEntries(res.branches.map((b) => [b.platformBranchId ?? 'none', b]));
    expect(byBranch[PA]).toMatchObject({ present: 2, absent: 1, halfDay: 1, salesCount: 1, salesAmount: 1000, feeBilled: 800, feeCollected: 300, feeDue: 500 });
    expect(byBranch.none).toMatchObject({ present: 1, absent: 0, salesCount: 0 });
  });

  it('an institute the ERP does not know is not found', async () => {
    await expect(new BranchFiguresService(prisma as never).read({ platformTenantId: PA, days: 30 }, NOW)).rejects.toThrow('not set up');
  });
});
