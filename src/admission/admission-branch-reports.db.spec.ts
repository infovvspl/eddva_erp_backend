import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { AdmActor, platformAdmActor } from './common/adm-actor';
import { AdmissionAccessService } from './common/admission-access.service';
import { AdmissionLookupService } from './common/admission-lookup.service';
import { AdmissionNumberingService } from './common/admission-numbering.service';
import { AdmissionSeatsService } from './common/admission-seats.service';
import { ApplicantsService } from './applicants/applicants.service';
import { ApplicationsService } from './applications/applications.service';
import { DashboardService } from './dashboard/dashboard.service';
import { EnquiriesService } from './enquiries/enquiries.service';
import { MeritListsService } from './merit-lists/merit-lists.service';
import { ReportsService } from './reports/reports.service';
import { TestsService } from './tests/tests.service';

/**
 * Branch-wise Admission, third slice (entrance tests, merit lists, reports, dashboard) against a REAL PostgreSQL. A test and a merit
 * list belong to one branch; applications can only be put on a list or a test of their own branch; every report and the dashboard
 * count only the caller's branches (seat figures stay institute-wide: a program's seats are shared); a closed branch is read-only;
 * the module login is unchanged. OFF unless ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-adm-3';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const ME = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';

suite('admission third slice (tests, merit lists, reports, dashboard), branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let applications: ApplicationsService;
  let enquiries: EnquiriesService;
  let tests: TestsService;
  let merit: MeritListsService;
  let reports: ReportsService;
  let dashboard: DashboardService;
  let branchA = '';
  let branchB = '';
  let sessionId = 0;
  let programId = 0;
  const audit = { log: jest.fn(async () => undefined) };
  const notifications = { queue: jest.fn(async () => undefined), queueMany: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    const lookup = new AdmissionLookupService(prisma as never);
    const access = new AdmissionAccessService(prisma as never);
    const numbering = new AdmissionNumberingService(prisma as never);
    const seats = new AdmissionSeatsService(prisma as never);
    const applicants = new ApplicantsService(prisma as never, lookup, audit as never, gate);
    applications = new ApplicationsService(prisma as never, lookup, numbering, seats, applicants, access, audit as never, notifications as never, gate);
    enquiries = new EnquiriesService(prisma as never, lookup, applications, audit as never, gate);
    tests = new TestsService(prisma as never, lookup, numbering, audit as never, notifications as never, gate);
    merit = new MeritListsService(prisma as never, lookup, audit as never, notifications as never, gate);
    reports = new ReportsService(prisma as never);
    dashboard = new DashboardService(prisma as never, reports);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['admission_applications', 'admission_enquiries', 'admission_applicants', 'admission_entrance_tests', 'admission_merit_lists', 'admission_fee_structures', 'admission_academic_sessions', 'admission_programs']) {
      await prisma.$executeRawUnsafe(`TRUNCATE ${t} RESTART IDENTITY CASCADE`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id = '${INSTITUTE}')`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id = '${INSTITUTE}'`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Adm Test 3', source: 'PLATFORM', edition: 'COACHING' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    sessionId = (await prisma.admissionAcademicSession.create({ data: { institute_id: INSTITUTE, name: '2027', start_date: new Date('2027-04-01'), end_date: new Date('2028-03-31'), status: 'active' } })).session_id;
    programId = (await prisma.admissionProgram.create({ data: { institute_id: INSTITUTE, name: 'Class 10', level: '10', total_seats: 50 } })).program_id;
    audit.log.mockClear();
  });

  const platformActor = (grants: Grant[], key: string): AdmActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'COACHING', mods: ['erp.admission'],
      grants, key, effectiveScope: 'all', branch: null, branches,
    };
    return platformAdmActor({ platformAccess: token });
  };
  const K = 'erp.admission.test.view';
  const KEYS = ['erp.admission.application.view', 'erp.admission.application.manage', 'erp.admission.enquiry.manage', 'erp.admission.test.view', 'erp.admission.test.manage', 'erp.admission.test.register', 'erp.admission.test.results', 'erp.admission.merit_list.view', 'erp.admission.merit_list.manage', 'erp.admission.merit_list.publish', 'erp.admission.report.view', 'erp.admission.dashboard.view'];
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const OWNER = () => platformActor([grant(['*'], KEYS, 'all')], K);
  const HEAD_A = () => platformActor([grant([PA], KEYS, 'branch')], K);
  const HEAD_B = () => platformActor([grant([PB], KEYS, 'branch')], K);
  const LEGACY: AdmActor = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true };

  async function applicationFor(actor: AdmActor, name: string, status: string) {
    const made = await applications.create(actor, { session_id: sessionId, program_id: programId, applicant: { name, phone: `90000${Math.floor(10000 + Math.random() * 89999)}` } } as never);
    await prisma.admissionApplication.update({ where: { application_id: made.application.application_id }, data: { status: status as never } });
    return made.application.application_id;
  }
  const testDto = (over: Record<string, unknown> = {}) => ({ name: 'Entrance', session_id: sessionId, program_id: programId, test_date: '2027-05-01', mode: 'online', max_marks: 100, ...over });

  it("entrance tests: created in the caller's branch, listed and opened per branch; another branch's is 404 to open, change, register for, list and mark", async () => {
    const ta = await tests.create(HEAD_A(), testDto({ name: 'A test' }) as never);
    const tb = await tests.create(HEAD_B(), testDto({ name: 'B test' }) as never);
    expect([ta.branch_id, tb.branch_id]).toEqual([branchA, branchB]);
    expect((await tests.findAll(HEAD_A(), {} as never)).data.map((t) => t.test_id)).toEqual([ta.test_id]);
    expect((await tests.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    await expect(tests.findOne(HEAD_A(), tb.test_id)).rejects.toMatchObject({ status: 404 });
    await expect(tests.update(HEAD_A(), tb.test_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(tests.register(HEAD_A(), tb.test_id, { application_ids: [1] } as never)).rejects.toMatchObject({ status: 404 });
    await expect(tests.listRegistrations(HEAD_A(), tb.test_id)).rejects.toMatchObject({ status: 404 });
    await expect(tests.recordResults(HEAD_A(), tb.test_id, { results: [] } as never)).rejects.toMatchObject({ status: 404 });
    await expect(tests.getResults(HEAD_A(), tb.test_id)).rejects.toMatchObject({ status: 404 });
  });

  it("entrance tests: only applications of the test's own branch can be registered (the other branch's is refused, nothing is registered); marks and ranks work inside the branch", async () => {
    const ta = await tests.create(HEAD_A(), testDto() as never);
    const a1 = await applicationFor(HEAD_A(), 'Asha', 'submitted');
    const a2 = await applicationFor(HEAD_A(), 'Anil', 'submitted');
    const b1 = await applicationFor(HEAD_B(), 'Bina', 'submitted');
    await expect(tests.register(HEAD_A(), ta.test_id, { application_ids: [a1, b1] } as never)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'REGISTRATION_REJECTED' }) });
    await expect(tests.register(OWNER(), ta.test_id, { application_ids: [b1] } as never)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'REGISTRATION_REJECTED' }) }); // the Owner cannot cross branches either
    expect(await prisma.admissionTestRegistration.count()).toBe(0);
    const regs = await tests.register(HEAD_A(), ta.test_id, { application_ids: [a1, a2] } as never);
    expect(regs).toHaveLength(2);
    await tests.recordResults(HEAD_A(), ta.test_id, { results: [{ application_id: a1, marks_obtained: 80 }, { application_id: a2, marks_obtained: 90 }] } as never);
    const results = await tests.getResults(HEAD_A(), ta.test_id);
    expect(results.map((r) => [r.application_id, r.rank])).toEqual([[a2, 1], [a1, 2]]);
  });

  it('merit lists: drawn up per branch from the branch\'s own applications; published only by their branch; the other branch\'s application cannot be put on a list', async () => {
    const a1 = await applicationFor(HEAD_A(), 'Asha', 'under_review');
    const b1 = await applicationFor(HEAD_B(), 'Bina', 'under_review');
    const entry = (id: number, rank: number) => ({ application_id: id, rank, category: 'general', outcome: 'selected' });
    await expect(merit.create(HEAD_A(), { session_id: sessionId, program_id: programId, criteria_description: 'Marks', entries: [entry(b1, 1)] } as never)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'MERIT_ENTRIES_REJECTED' }) });
    const la = await merit.create(HEAD_A(), { session_id: sessionId, program_id: programId, criteria_description: 'Marks', entries: [entry(a1, 1)] } as never);
    const lb = await merit.create(HEAD_B(), { session_id: sessionId, program_id: programId, criteria_description: 'Marks', entries: [entry(b1, 1)] } as never);
    expect([la.branch_id, lb.branch_id]).toEqual([branchA, branchB]);
    expect((await merit.findAll(HEAD_A(), {} as never)).data.map((l) => l.merit_list_id)).toEqual([la.merit_list_id]);
    expect((await merit.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    await expect(merit.findOne(HEAD_A(), lb.merit_list_id)).rejects.toMatchObject({ status: 404 });
    await expect(merit.update(HEAD_A(), lb.merit_list_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(merit.replaceEntries(HEAD_A(), lb.merit_list_id, { entries: [entry(a1, 1)] } as never)).rejects.toMatchObject({ status: 404 });
    await expect(merit.publish(HEAD_A(), lb.merit_list_id)).rejects.toMatchObject({ status: 404 });
    const published = await merit.publish(HEAD_A(), la.merit_list_id);
    expect(published.applications_moved).toHaveLength(1);
    expect((await prisma.admissionApplication.findUniqueOrThrow({ where: { application_id: a1 } })).status).toBe('shortlisted');
    expect((await prisma.admissionApplication.findUniqueOrThrow({ where: { application_id: b1 } })).status).toBe('under_review'); // untouched
  });

  it('reports and dashboard: every count covers only the caller\'s branches; the Owner sees all; seat figures stay institute-wide', async () => {
    await applicationFor(HEAD_A(), 'Asha', 'submitted');
    await applicationFor(HEAD_A(), 'Anil', 'submitted');
    await applicationFor(HEAD_B(), 'Bina', 'submitted');
    await enquiries.create(HEAD_A(), { name: 'Lead A', phone: '9000000061', source: 'walk_in' } as never);
    await enquiries.create(HEAD_B(), { name: 'Lead B1', phone: '9000000062', source: 'walk_in' } as never);
    await enquiries.create(HEAD_B(), { name: 'Lead B2', phone: '9000000063', source: 'walk_in' } as never);
    const f = (actor: AdmActor) => reports.funnel(actor, {} as never);
    expect((await f(HEAD_A())).totals).toMatchObject({ applications: 2, enquiries: 1 });
    expect((await f(HEAD_B())).totals).toMatchObject({ applications: 1, enquiries: 2 });
    expect((await f(OWNER())).totals).toMatchObject({ applications: 3, enquiries: 3 });
    expect((await f(LEGACY)).totals).toMatchObject({ applications: 3, enquiries: 3 });
    expect((await f(HEAD_A())).applications_by_status).toEqual({ submitted: 2 });
    const sum = (actor: AdmActor) => dashboard.summary(actor, {} as never);
    expect((await sum(HEAD_A())).kpis).toMatchObject({ applications: 2, total_enquiries: 1 });
    expect((await sum(OWNER())).kpis).toMatchObject({ applications: 3, total_enquiries: 3 });
    expect((await reports.documents(HEAD_B(), {} as never)).applications).toBeDefined();
    expect((await reports.admissions(HEAD_A(), {} as never)).data).toEqual([]);
    expect((await reports.offers(HEAD_A(), {} as never)).data).toBeDefined();
    // seats: a program's capacity is shared, so both branches see the same institute-wide figures
    expect((await reports.seats(HEAD_A(), {} as never)).totals.total_seats).toBe(50);
    expect((await reports.seats(HEAD_B(), {} as never)).totals).toEqual((await reports.seats(OWNER(), {} as never)).totals);
  });

  it('a closed branch is read-only for tests and merit lists (422), and can still be read; the module login is unchanged', async () => {
    const ta = await tests.create(HEAD_A(), testDto() as never);
    const la = await merit.create(HEAD_A(), { session_id: sessionId, program_id: programId, criteria_description: 'Marks' } as never);
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(tests.create(HEAD_A(), testDto({ name: 'late' }) as never)).rejects.toMatchObject({ status: 422 });
    await expect(tests.update(HEAD_A(), ta.test_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(merit.update(HEAD_A(), la.merit_list_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 422 });
    expect((await tests.findOne(HEAD_A(), ta.test_id)).test_id).toBe(ta.test_id);
    expect((await tests.findAll(LEGACY, {} as never)).data).toHaveLength(1);
    const legacyTest = await tests.create(LEGACY, testDto({ name: 'legacy' }) as never);
    expect(legacyTest.branch_id).toBeNull();
  });
});
