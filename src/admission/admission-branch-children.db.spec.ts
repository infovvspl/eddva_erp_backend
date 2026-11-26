import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { AdmActor, platformAdmActor } from './common/adm-actor';
import { AdmissionAccessService } from './common/admission-access.service';
import { AdmissionLookupService } from './common/admission-lookup.service';
import { AdmissionNumberingService } from './common/admission-numbering.service';
import { AdmissionScopeService } from './common/admission-scope.service';
import { AdmissionSeatsService } from './common/admission-seats.service';
import { ApplicantsService } from './applicants/applicants.service';
import { ApplicationFeesService } from './application-fees/application-fees.service';
import { ApplicationsService } from './applications/applications.service';
import { ConfirmationsService } from './confirmations/confirmations.service';
import { DocumentsService } from './documents/documents.service';
import { AdmissionPaymentsService } from './fees/admission-payments.service';
import { InterviewsService } from './interviews/interviews.service';
import { OffersService } from './offers/offers.service';

/**
 * Branch-wise Admission, second slice (what hangs off an application: documents, application fees, interviews, offers, admission
 * payments, confirmations) against a REAL PostgreSQL. Everything is reached through the application: another branch's application
 * is a 404 for all of it; a closed branch is read-only; the module login is unchanged. OFF unless ERP_TEST_DATABASE_URL is set;
 * refuses anything but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-adm-2';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const ME = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';

suite('admission second slice (what hangs off an application), branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let applications: ApplicationsService;
  let documents: DocumentsService;
  let appFees: ApplicationFeesService;
  let interviews: InterviewsService;
  let offers: OffersService;
  let payments: AdmissionPaymentsService;
  let confirmations: ConfirmationsService;
  let branchA = '';
  let branchB = '';
  let sessionId = 0;
  let programId = 0;
  const audit = { log: jest.fn(async () => undefined) };
  const notifications = { queue: jest.fn(async () => undefined), queueMany: jest.fn(async () => undefined) };
  const autoPosting = { postAdmissionFee: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    const lookup = new AdmissionLookupService(prisma as never);
    const scopes = new AdmissionScopeService(lookup, gate);
    const access = new AdmissionAccessService(prisma as never);
    const numbering = new AdmissionNumberingService(prisma as never);
    const seats = new AdmissionSeatsService(prisma as never);
    const applicants = new ApplicantsService(prisma as never, lookup, audit as never, gate);
    applications = new ApplicationsService(prisma as never, lookup, numbering, seats, applicants, access, audit as never, notifications as never, gate);
    documents = new DocumentsService(prisma as never, lookup, scopes, audit as never);
    appFees = new ApplicationFeesService(prisma as never, lookup, scopes, audit as never);
    interviews = new InterviewsService(prisma as never, lookup, scopes, access, audit as never, notifications as never);
    offers = new OffersService(prisma as never, lookup, scopes, seats, audit as never, notifications as never);
    payments = new AdmissionPaymentsService(prisma as never, lookup, scopes, numbering, audit as never, notifications as never, autoPosting as never);
    confirmations = new ConfirmationsService(prisma as never, lookup, scopes, numbering, audit as never, notifications as never);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['admission_applications', 'admission_applicants', 'admission_fee_structures', 'admission_academic_sessions', 'admission_programs']) {
      await prisma.$executeRawUnsafe(`TRUNCATE ${t} RESTART IDENTITY CASCADE`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id = '${INSTITUTE}')`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id = '${INSTITUTE}'`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Adm Test 2', source: 'PLATFORM', edition: 'COACHING' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    sessionId = (await prisma.admissionAcademicSession.create({ data: { institute_id: INSTITUTE, name: '2027', start_date: new Date('2027-04-01'), end_date: new Date('2028-03-31'), status: 'active' } })).session_id;
    programId = (await prisma.admissionProgram.create({ data: { institute_id: INSTITUTE, name: 'Class 10', level: '10', total_seats: 50 } })).program_id;
    await prisma.admissionFeeStructure.create({ data: { institute_id: INSTITUTE, program_id: programId, session_id: sessionId, amount: 1000, due_date: new Date('2027-06-30') } });
    audit.log.mockClear();
    notifications.queue.mockClear();
  });

  const platformActor = (grants: Grant[], key: string): AdmActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'COACHING', mods: ['erp.admission'],
      grants, key, effectiveScope: 'all', branch: null, branches,
    };
    return platformAdmActor({ platformAccess: token });
  };
  const K = 'erp.admission.application.view'; // any key in the grants: the scope is the same for all of them here
  const KEYS = [
    'erp.admission.application.view', 'erp.admission.application.manage', 'erp.admission.document.view', 'erp.admission.document.manage', 'erp.admission.document.verify',
    'erp.admission.application_fee.view', 'erp.admission.application_fee.record', 'erp.admission.interview.view', 'erp.admission.interview.manage', 'erp.admission.interview.evaluate',
    'erp.admission.offer.view', 'erp.admission.offer.manage', 'erp.admission.offer.respond', 'erp.admission.payment.view', 'erp.admission.payment.record',
    'erp.admission.confirmation.view', 'erp.admission.confirmation.manage',
  ];
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const OWNER = (key: string) => platformActor([grant(['*'], KEYS, 'all')], key);
  const HEAD_A = (key: string) => platformActor([grant([PA], KEYS, 'branch')], key);
  const HEAD_B = (key: string) => platformActor([grant([PB], KEYS, 'branch')], key);
  const LEGACY: AdmActor = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true };

  /** An application in the caller's branch, moved straight to a status (the steps before it are slice 1's job). */
  async function applicationFor(actor: AdmActor, name: string, status: string) {
    const made = await applications.create(actor, { session_id: sessionId, program_id: programId, applicant: { name, phone: `90000${Math.floor(10000 + Math.random() * 89999)}` } } as never);
    await prisma.admissionApplication.update({ where: { application_id: made.application.application_id }, data: { status: status as never } });
    return made.application.application_id;
  }
  const inFuture = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const today = () => new Date().toISOString().slice(0, 10);

  it('interviews: scheduled only on the caller\'s own branch\'s application; listed, opened, marked and scored per branch; a panel cannot be named on this sign-in', async () => {
    const a = await applicationFor(HEAD_A(K), 'Asha', 'submitted');
    const b = await applicationFor(HEAD_B(K), 'Bina', 'submitted');
    const slot = { scheduled_datetime: inFuture(3), mode: 'offline', venue_or_link: 'Room 1' };
    await expect(interviews.schedule(HEAD_A(K), { application_id: b, ...slot } as never)).rejects.toMatchObject({ status: 404 });
    await expect(interviews.schedule(HEAD_A(K), { application_id: a, ...slot, panelist_ids: ['someone'] } as never)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ASSIGN_NOT_AVAILABLE' }) });
    const ia = await interviews.schedule(HEAD_A(K), { application_id: a, ...slot } as never);
    const ib = await interviews.schedule(HEAD_B(K), { application_id: b, ...slot } as never);
    expect((await interviews.findAll(HEAD_A(K), {} as never)).data.map((i) => i.interview_id)).toEqual([ia.interview_id]);
    expect((await interviews.findAll(OWNER(K), {} as never)).data).toHaveLength(2);
    await expect(interviews.findOne(HEAD_A(K), ib.interview_id)).rejects.toMatchObject({ status: 404 });
    await expect(interviews.reschedule(HEAD_A(K), ib.interview_id, { venue_or_link: 'Room 9' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(interviews.setStatus(HEAD_A(K), ib.interview_id, { status: 'completed' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(interviews.evaluate(HEAD_A(K), ib.interview_id, { score: 8, recommendation: 'recommend' } as never)).rejects.toMatchObject({ status: 404 });
    const scored = await interviews.evaluate(HEAD_A(K), ia.interview_id, { score: 8, recommendation: 'recommend' } as never);
    expect(scored.evaluator_id).toBe(ME);
    expect((await prisma.admissionInterview.findUniqueOrThrow({ where: { interview_id: ib.interview_id } })).status).toBe('scheduled');
  });

  it('documents and application fees: reached only through the caller\'s own branch\'s application (404 otherwise); a closed branch refuses a new fee (422) but can still be read', async () => {
    const a = await applicationFor(HEAD_A(K), 'Asha', 'submitted');
    const b = await applicationFor(HEAD_B(K), 'Bina', 'submitted');
    const docB = await prisma.admissionApplicationDocument.create({ data: { application_id: b, document_type: 'photo', file_name: 'x.png', file_url: 'uploads/x.png', mime_type: 'image/png', size_bytes: 10 } });
    await prisma.admissionApplicationDocument.create({ data: { application_id: a, document_type: 'photo', file_name: 'a.png', file_url: 'uploads/a.png', mime_type: 'image/png', size_bytes: 10 } });
    await expect(documents.findAll(HEAD_A(K), b)).rejects.toMatchObject({ status: 404 });
    await expect(documents.findOne(HEAD_A(K), b, docB.document_id)).rejects.toMatchObject({ status: 404 });
    await expect(documents.verify(HEAD_A(K), b, docB.document_id)).rejects.toMatchObject({ status: 404 });
    await expect(documents.upload(HEAD_A(K), b, undefined, { document_type: 'photo' } as never)).rejects.toMatchObject({ status: 404 });
    expect(await documents.findAll(HEAD_A(K), a)).toHaveLength(1);
    expect((await documents.findAll(OWNER(K), b))).toHaveLength(1);
    const fee = { amount: 500, payment_date: today(), payment_mode: 'cash', status: 'success' };
    await expect(appFees.record(HEAD_A(K), b, fee as never)).rejects.toMatchObject({ status: 404 });
    await expect(appFees.list(HEAD_A(K), b)).rejects.toMatchObject({ status: 404 });
    expect((await appFees.record(HEAD_A(K), a, fee as never)).status).toBe('success');
    expect((await appFees.list(HEAD_A(K), a)).is_paid).toBe(true);
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(appFees.record(HEAD_A(K), a, { ...fee, status: 'pending' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(documents.upload(HEAD_A(K), a, undefined, { document_type: 'photo' } as never)).rejects.toMatchObject({ status: 422 });
    expect((await appFees.list(HEAD_A(K), a)).is_paid).toBe(true); // still readable
  });

  it('offer, payment and confirmation: each branch runs its own application through; the other branch\'s is 404 at every step; lists are per branch; the Owner sees all', async () => {
    const a = await applicationFor(HEAD_A(K), 'Asha', 'shortlisted');
    const b = await applicationFor(HEAD_B(K), 'Bina', 'shortlisted');
    const offer = { offer_expiry_date: inFuture(10), seat_category: 'general' };
    await expect(offers.issue(HEAD_A(K), b, offer as never)).rejects.toMatchObject({ status: 404 });
    await offers.issue(HEAD_A(K), a, offer as never);
    await offers.issue(HEAD_B(K), b, offer as never);
    await expect(offers.getForApplication(HEAD_A(K), b)).rejects.toMatchObject({ status: 404 });
    await expect(offers.accept(HEAD_A(K), b)).rejects.toMatchObject({ status: 404 });
    await expect(offers.decline(HEAD_A(K), b, {} as never)).rejects.toMatchObject({ status: 404 });
    expect((await offers.findAll(HEAD_A(K), {} as never)).data).toHaveLength(1);
    expect((await offers.findAll(OWNER(K), {} as never)).data).toHaveLength(2);
    await offers.accept(HEAD_A(K), a);
    await offers.accept(HEAD_B(K), b);

    const pay = { amount_paid: 1000, payment_date: today(), payment_mode: 'cash' };
    await expect(payments.record(HEAD_A(K), b, pay as never)).rejects.toMatchObject({ status: 404 });
    await expect(payments.listForApplication(HEAD_A(K), b)).rejects.toMatchObject({ status: 404 });
    await payments.record(HEAD_A(K), a, pay as never);
    await payments.record(HEAD_B(K), b, pay as never);
    expect((await payments.findAll(HEAD_A(K), {} as never)).data).toHaveLength(1);
    expect((await payments.findAll(OWNER(K), {} as never)).data).toHaveLength(2);
    const payB = (await payments.findAll(HEAD_B(K), {} as never)).data[0];
    await expect(payments.findOne(HEAD_A(K), payB.payment_id)).rejects.toMatchObject({ status: 404 });

    await expect(confirmations.confirm(HEAD_A(K), b)).rejects.toMatchObject({ status: 404 });
    await confirmations.confirm(HEAD_A(K), a);
    const confB = await confirmations.confirm(HEAD_B(K), b);
    await expect(confirmations.getForApplication(HEAD_A(K), b)).rejects.toMatchObject({ status: 404 });
    await expect(confirmations.findOne(HEAD_A(K), confB.confirmation_id)).rejects.toMatchObject({ status: 404 });
    await expect(confirmations.linkStudent(HEAD_A(K), confB.confirmation_id, { student_ref: 'S-1' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(confirmations.cancel(HEAD_A(K), b, { reason: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    expect((await confirmations.findAll(HEAD_A(K), {} as never)).data).toHaveLength(1);
    expect((await confirmations.findAll(OWNER(K), {} as never)).data).toHaveLength(2);
    expect((await prisma.admissionApplication.findUniqueOrThrow({ where: { application_id: b } })).status).toBe('admitted'); // untouched by the refused calls
  });

  it('the module login is unchanged: it reaches every branch\'s application and what hangs off it', async () => {
    const a = await applicationFor(HEAD_A(K), 'Asha', 'submitted');
    await prisma.admissionApplicationDocument.create({ data: { application_id: a, document_type: 'photo', file_name: 'a.png', file_url: 'uploads/a.png', mime_type: 'image/png', size_bytes: 10 } });
    expect(await documents.findAll(LEGACY, a)).toHaveLength(1);
    expect((await appFees.list(LEGACY, a)).is_paid).toBe(false);
    expect((await interviews.schedule(LEGACY, { application_id: a, scheduled_datetime: inFuture(2), mode: 'online', venue_or_link: 'https://meet.example/x' } as never)).application_id).toBe(a);
  });
});
