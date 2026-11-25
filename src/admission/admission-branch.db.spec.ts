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
import { EnquiriesService } from './enquiries/enquiries.service';

/**
 * Branch-wise Admission, first slice (enquiries and follow-ups, applicants, applications) against a REAL PostgreSQL.
 * A record belongs to one branch; a branch user sees and changes only their branch; the Owner (the whole institute) sees all,
 * including rows with no branch; a closed branch is read-only; the module login is unchanged. OFF unless ERP_TEST_DATABASE_URL is
 * set; refuses anything but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-adm-1';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const ME = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';

suite('admission first slice (enquiries, applicants, applications), branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let enquiries: EnquiriesService;
  let applicants: ApplicantsService;
  let applications: ApplicationsService;
  let branchA = '';
  let branchB = '';
  let sessionId = 0;
  let programId = 0;
  const audit = { log: jest.fn(async () => undefined) };
  const notifications = { queue: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    const lookup = new AdmissionLookupService(prisma as never);
    const access = new AdmissionAccessService(prisma as never);
    applicants = new ApplicantsService(prisma as never, lookup, audit as never, gate);
    applications = new ApplicationsService(prisma as never, lookup, new AdmissionNumberingService(prisma as never), new AdmissionSeatsService(prisma as never), applicants, access, audit as never, notifications as never, gate);
    enquiries = new EnquiriesService(prisma as never, lookup, applications, audit as never, gate);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['admission_applications', 'admission_enquiry_followups', 'admission_enquiries', 'admission_applicants', 'admission_academic_sessions', 'admission_programs']) {
      await prisma.$executeRawUnsafe(`TRUNCATE ${t} RESTART IDENTITY CASCADE`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id = '${INSTITUTE}')`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id = '${INSTITUTE}'`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Adm Test', source: 'PLATFORM', edition: 'COACHING' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    sessionId = (await prisma.admissionAcademicSession.create({ data: { institute_id: INSTITUTE, name: '2027', start_date: new Date('2027-04-01'), end_date: new Date('2028-03-31'), status: 'active' } })).session_id;
    programId = (await prisma.admissionProgram.create({ data: { institute_id: INSTITUTE, name: 'Class 10', level: '10', total_seats: 50 } })).program_id;
    audit.log.mockClear();
    notifications.queue.mockClear();
  });

  const platformActor = (grants: Grant[], key: string, named?: string): AdmActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'COACHING', mods: ['erp.admission'],
      grants, key, effectiveScope: 'all', branch: named ? branches.get(named)! : null, branches,
    };
    return platformAdmActor({ platformAccess: token });
  };
  const K = {
    qview: 'erp.admission.enquiry.view', qmanage: 'erp.admission.enquiry.manage', qassign: 'erp.admission.enquiry.assign', qconvert: 'erp.admission.enquiry.convert',
    pview: 'erp.admission.applicant.view', pmanage: 'erp.admission.applicant.manage',
    aview: 'erp.admission.application.view', amanage: 'erp.admission.application.manage', areview: 'erp.admission.application.review', adelete: 'erp.admission.application.delete',
  };
  const ALL_KEYS = Object.values(K);
  const NO_REVIEW = ALL_KEYS.filter((k) => k !== K.areview);
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const OWNER = (key: string) => platformActor([grant(['*'], ALL_KEYS, 'all')], key);
  const HEAD_A = (key: string) => platformActor([grant([PA], ALL_KEYS, 'branch')], key);
  const HEAD_B = (key: string) => platformActor([grant([PB], ALL_KEYS, 'branch')], key);
  const COUNSELLOR_A = (key: string) => platformActor([grant([PA], NO_REVIEW, 'branch')], key);
  const LEGACY: AdmActor = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true };

  const lead = (actor: AdmActor, name: string, phone = '9000000001') => enquiries.create(actor, { name, phone, source: 'walk_in' } as never);
  const enquiryIds = async (actor: AdmActor) => (await enquiries.findAll(actor, {} as never)).data.map((e) => e.enquiry_id).sort();
  const person = (name: string, phone = '9000000002') => ({ name, phone });
  const apply = (actor: AdmActor, name: string, extra: Record<string, unknown> = {}) =>
    applications.create(actor, { session_id: sessionId, program_id: programId, applicant: person(name), ...extra } as never);
  const applicationIds = async (actor: AdmActor) => (await applications.findAll(actor, {} as never)).data.map((a) => a.application_id).sort();

  it("enquiries: created in the caller's branch, listed and opened per branch, the Owner sees all", async () => {
    const qa = await lead(HEAD_A(K.qmanage), 'Asha');
    const qb = await lead(HEAD_B(K.qmanage), 'Bina');
    expect([qa.branch_id, qb.branch_id]).toEqual([branchA, branchB]);
    expect(await enquiryIds(HEAD_A(K.qview))).toEqual([qa.enquiry_id]);
    expect(await enquiryIds(HEAD_B(K.qview))).toEqual([qb.enquiry_id]);
    expect(await enquiryIds(OWNER(K.qview))).toEqual([qa.enquiry_id, qb.enquiry_id].sort());
    await expect(enquiries.findOne(HEAD_A(K.qview), qb.enquiry_id)).rejects.toMatchObject({ status: 404 });
    expect((await enquiries.findOne(HEAD_A(K.qview), qa.enquiry_id)).enquiry_id).toBe(qa.enquiry_id);
  });

  it("enquiries: another branch's enquiry cannot be changed, moved along, followed up, listed or deleted (404); a follow-up in their own works", async () => {
    const qa = await lead(HEAD_A(K.qmanage), 'Asha');
    const qb = await lead(HEAD_B(K.qmanage), 'Bina');
    const A = HEAD_A(K.qmanage);
    await expect(enquiries.update(A, qb.enquiry_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(enquiries.changeStatus(A, qb.enquiry_id, { status: 'contacted' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(enquiries.addFollowup(A, qb.enquiry_id, { notes: 'x', followup_date: '2026-12-01' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(enquiries.listFollowups(HEAD_A(K.qview), qb.enquiry_id)).rejects.toMatchObject({ status: 404 });
    await expect(enquiries.remove(A, qb.enquiry_id)).rejects.toMatchObject({ status: 404 });
    const f = await enquiries.addFollowup(A, qa.enquiry_id, { notes: 'Called', followup_date: '2026-12-01' } as never);
    expect(f.enquiry_id).toBe(qa.enquiry_id);
    expect((await enquiries.findOne(A, qa.enquiry_id)).status).toBe('contacted');
    expect(await prisma.admissionEnquiry.findUniqueOrThrow({ where: { enquiry_id: qb.enquiry_id } })).toMatchObject({ status: 'new', deleted_at: null, name: 'Bina' });
  });

  it('enquiries: giving one to a team member is refused for a platform sign-in for now (422), at create and at assign', async () => {
    const qa = await lead(HEAD_A(K.qmanage), 'Asha');
    await expect(enquiries.assign(HEAD_A(K.qassign), qa.enquiry_id, { assigned_to: 'someone' } as never)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ASSIGN_NOT_AVAILABLE' }) });
    await expect(enquiries.create(HEAD_A(K.qmanage), { name: 'X', phone: '9000000003', source: 'walk_in', assigned_to: 'someone' } as never)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ASSIGN_NOT_AVAILABLE' }) });
  });

  it("applicants: filed in the caller's branch; the same person in two branches is two records (no reuse across branches); listed and opened per branch", async () => {
    const pa = await applicants.create(HEAD_A(K.pmanage), person('Ravi') as never);
    const pb = await applicants.create(HEAD_B(K.pmanage), person('Ravi') as never); // same name and phone, other branch: not a duplicate
    expect([pa.branch_id, pb.branch_id]).toEqual([branchA, branchB]);
    await expect(applicants.create(HEAD_A(K.pmanage), person('Ravi') as never)).rejects.toMatchObject({ status: 409 }); // the duplicate rule still holds inside a branch
    expect((await applicants.findAll(HEAD_A(K.pview), {} as never)).data.map((x) => x.applicant_id)).toEqual([pa.applicant_id]);
    expect((await applicants.findAll(OWNER(K.pview), {} as never)).data).toHaveLength(2);
    await expect(applicants.findOne(HEAD_A(K.pview), pb.applicant_id)).rejects.toMatchObject({ status: 404 });
    await expect(applicants.update(HEAD_A(K.pmanage), pb.applicant_id, { address: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    expect((await applicants.update(HEAD_A(K.pmanage), pa.applicant_id, { address: 'Puri' } as never)).address).toBe('Puri');
  });

  it("applications: started in the caller's branch with a new applicant in the same branch; listed, opened, changed per branch; the Owner sees all", async () => {
    const a = await apply(HEAD_A(K.amanage), 'Asha');
    const b = await apply(HEAD_B(K.amanage), 'Bina');
    expect([a.application.branch_id, b.application.branch_id]).toEqual([branchA, branchB]);
    expect((await prisma.admissionApplicant.findUniqueOrThrow({ where: { applicant_id: a.application.applicant_id } })).branch_id).toBe(branchA);
    expect(await applicationIds(HEAD_A(K.aview))).toEqual([a.application.application_id]);
    expect(await applicationIds(OWNER(K.aview))).toEqual([a.application.application_id, b.application.application_id].sort());
    const A = HEAD_A(K.amanage);
    await expect(applications.findOne(HEAD_A(K.aview), b.application.application_id)).rejects.toMatchObject({ status: 404 });
    await expect(applications.getStatus(HEAD_A(K.aview), b.application.application_id)).rejects.toMatchObject({ status: 404 });
    await expect(applications.activity(HEAD_A(K.aview), b.application.application_id)).rejects.toMatchObject({ status: 404 });
    await expect(applications.update(A, b.application.application_id, { application_date: '2027-01-01' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(applications.changeStatus(A, b.application.application_id, { status: 'cancelled', reason: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(applications.remove(HEAD_A(K.adelete), b.application.application_id)).rejects.toMatchObject({ status: 404 });
    expect((await applications.changeStatus(A, a.application.application_id, { status: 'cancelled', reason: 'changed mind' } as never)).status).toBe('cancelled');
    expect((await applications.findOne(OWNER(K.aview), b.application.application_id)).status).toBe('draft');
  });

  it("applications: an applicant or an enquiry from another branch cannot be used (404); the Owner cannot join two branches' records (422)", async () => {
    const pb = await applicants.create(HEAD_B(K.pmanage), person('Bina') as never);
    const qb = await lead(HEAD_B(K.qmanage), 'Bina Q', '9000000007');
    const qa = await lead(HEAD_A(K.qmanage), 'Asha Q', '9000000008');
    await expect(applications.create(HEAD_A(K.amanage), { session_id: sessionId, program_id: programId, applicant_id: pb.applicant_id } as never)).rejects.toMatchObject({ status: 404 });
    await expect(applications.create(HEAD_A(K.amanage), { session_id: sessionId, program_id: programId, applicant: person('Z'), source_enquiry_id: qb.enquiry_id } as never)).rejects.toMatchObject({ status: 404 });
    await expect(applications.create(OWNER(K.amanage), { session_id: sessionId, program_id: programId, applicant_id: pb.applicant_id, source_enquiry_id: qa.enquiry_id } as never)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'BRANCH_MISMATCH' }) });
    expect(await prisma.admissionApplication.count()).toBe(0);
  });

  it("convert: a head converts their own enquiry (the application stays in their branch); another branch's is 404; the Owner's conversion takes the enquiry's branch", async () => {
    const qa = await lead(HEAD_A(K.qmanage), 'Asha');
    const qb = await lead(HEAD_B(K.qmanage), 'Bina', '9000000009');
    await expect(enquiries.convert(HEAD_A(K.qconvert), qb.enquiry_id, { session_id: sessionId, program_id: programId } as never)).rejects.toMatchObject({ status: 404 });
    const done = await enquiries.convert(HEAD_A(K.qconvert), qa.enquiry_id, { session_id: sessionId, program_id: programId } as never);
    expect(done.application.branch_id).toBe(branchA);
    expect((await prisma.admissionApplicant.findUniqueOrThrow({ where: { applicant_id: done.application.applicant_id } })).branch_id).toBe(branchA);
    expect((await prisma.admissionEnquiry.findUniqueOrThrow({ where: { enquiry_id: qa.enquiry_id } })).status).toBe('converted');
    const ownerDone = await enquiries.convert(OWNER(K.qconvert), qb.enquiry_id, { session_id: sessionId, program_id: programId } as never);
    expect(ownerDone.application.branch_id).toBe(branchB); // inherited from the enquiry, not filed under "the whole institute"
  });

  it('convert: needs the permission to start applications as well (403 without it)', async () => {
    const qa = await lead(HEAD_A(K.qmanage), 'Asha');
    const onlyConvert = platformActor([grant([PA], [K.qconvert, K.qview], 'branch')], K.qconvert);
    await expect(enquiries.convert(onlyConvert, qa.enquiry_id, { session_id: sessionId, program_id: programId } as never)).rejects.toMatchObject({ status: 403 });
    expect((await prisma.admissionEnquiry.findUniqueOrThrow({ where: { enquiry_id: qa.enquiry_id } })).status).toBe('new');
  });

  it('review decisions need the review key: a counsellor without it is refused (403), a head with it moves the application along', async () => {
    const a = await apply(HEAD_A(K.amanage), 'Asha');
    await prisma.admissionApplication.update({ where: { application_id: a.application.application_id }, data: { status: 'submitted' } });
    await expect(applications.changeStatus(COUNSELLOR_A(K.amanage), a.application.application_id, { status: 'under_review' } as never)).rejects.toMatchObject({ status: 403 });
    expect((await applications.changeStatus(HEAD_A(K.amanage), a.application.application_id, { status: 'under_review' } as never)).status).toBe('under_review');
  });

  it('a closed branch is read-only: nothing can be created, changed or deleted in it (422), and it can still be read', async () => {
    const qa = await lead(HEAD_A(K.qmanage), 'Asha');
    const a = await apply(HEAD_A(K.amanage), 'Asha Applicant', { applicant: person('Asha Applicant', '9000000011') });
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(lead(HEAD_A(K.qmanage), 'New', '9000000012')).rejects.toMatchObject({ status: 422 });
    await expect(enquiries.update(HEAD_A(K.qmanage), qa.enquiry_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(apply(HEAD_A(K.amanage), 'Late', { applicant: person('Late', '9000000013') })).rejects.toMatchObject({ status: 422 });
    await expect(applications.remove(HEAD_A(K.adelete), a.application.application_id)).rejects.toMatchObject({ status: 422 });
    expect((await applications.findOne(HEAD_A(K.aview), a.application.application_id)).application_id).toBe(a.application.application_id);
    expect(await enquiryIds(HEAD_A(K.qview))).toEqual([qa.enquiry_id]);
  });

  it('the module login is unchanged: it sees the whole institute, and what it creates has no branch', async () => {
    const qa = await lead(HEAD_A(K.qmanage), 'Asha');
    const legacyLead = await lead(LEGACY, 'Walk-in', '9000000020');
    expect(legacyLead.branch_id).toBeNull();
    expect(await enquiryIds(LEGACY)).toEqual([qa.enquiry_id, legacyLead.enquiry_id].sort());
    const made = await apply(LEGACY, 'Legacy Applicant', { applicant: person('Legacy Applicant', '9000000021') });
    expect(made.application.branch_id).toBeNull();
    // the whole-institute rows (no branch) are not shown to a branch head, but the Owner and the module login see them
    expect(await applicationIds(HEAD_A(K.aview))).toEqual([]);
    expect(await applicationIds(OWNER(K.aview))).toEqual([made.application.application_id]);
  });
});
