import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { FeeActor, platformFeeActor } from './common/fee-actor';
import { FeeNumberingService } from './common/fee-numbering.service';
import { FeePaymentsService } from './payments/fee-payments.service';
import { FeeReportsService } from './reports/fee-reports.service';
import { FeeStudentsService } from './students/fee-students.service';

/**
 * Branch-wise student fees against a REAL PostgreSQL: a fee student and a payment belong to one branch; a branch user sees and
 * changes only their branch; the Owner (the whole institute) sees all, including rows with no branch (everything from before);
 * a module login (the existing Fees login) is unchanged. OFF unless ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL
 * database whose name ends in _test (it empties the fee tables and test tenants). Prepare with:
 *   createdb erp_fees_test ; DATABASE_URL='postgres://...:5440/erp_fees_test?schema=erp' npx prisma migrate deploy
 *   ERP_TEST_DATABASE_URL='postgres://...:5440/erp_fees_test?schema=erp' npx jest --runInBand src/student-fees/fees-branch.db.spec.ts
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-fees-1';
const OTHER_INSTITUTE = 'inst-fees-2';
const PA = 'a3f5c9d2-7e14-4b86-90ac-1d2e3f4a5b6c'; // platform branch ids
const PB = 'd81b3e60-95fa-4a2c-b7d4-8c0e6f1a2b39';
const ME = 'lms_coaching:6f1c2d0e-3b7a-4c58-9e21-5a4d7b8c9f10';

suite('student fees, branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let students: FeeStudentsService;
  let payments: FeePaymentsService;
  let reports: FeeReportsService;
  let branchA = '';
  let branchB = '';
  let classId = 0;
  let structureId = 0;
  const notifications = { queueMany: jest.fn(async () => undefined) };
  const autoPosting = { postTuitionFeePayment: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    students = new FeeStudentsService(prisma as never, gate);
    payments = new FeePaymentsService(prisma as never, new FeeNumberingService(), notifications as never, autoPosting as never, gate);
    reports = new FeeReportsService(prisma as never);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['fee_payments_classwise', 'fee_students', 'fee_structures_classwise', 'fee_classes', 'fee_number_sequences', 'fee_notifications']) {
      await prisma.$executeRawUnsafe(`TRUNCATE ${t} RESTART IDENTITY CASCADE`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id IN ('${INSTITUTE}','${OTHER_INSTITUTE}'))`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id IN ('${INSTITUTE}','${OTHER_INSTITUTE}')`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Fees Test', source: 'PLATFORM', edition: 'COACHING' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    classId = (await prisma.feeClass.create({ data: { institute_id: INSTITUTE, name: 'Grade 5', academic_year: '2026-27' } })).class_id;
    structureId = (await prisma.feeStructure.create({ data: { institute_id: INSTITUTE, class_id: classId, term_name: 'Term 1', amount: 10000, due_date: new Date('2026-12-01'), academic_year: '2026-27' } })).structure_id;
    notifications.queueMany.mockClear();
  });

  /** A platform actor as the guard would leave it: grants, the branch map, and the key the route asked for. */
  const platformActor = (grants: Grant[], key: string, named?: string): FeeActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const access: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'COACHING', mods: ['erp.fees'],
      grants, key, effectiveScope: 'all', branch: named ? branches.get(named)! : null, branches,
    };
    return platformFeeActor({ platformAccess: access });
  };
  const KEY = { view: 'erp.fees.student.view', manage: 'erp.fees.student.manage', record: 'erp.fees.payment.record', pview: 'erp.fees.payment.view', report: 'erp.fees.report.view' };
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);

  const OWNER = (key: string, named?: string) => platformActor([grant(['*'], Object.values(KEY), 'all')], key, named); // `named`: the branch the request named (the guard resolves it)
  const HEAD_A = (key: string) => platformActor([grant([PA], Object.values(KEY), 'branch')], key);
  const HEAD_B = (key: string) => platformActor([grant([PB], Object.values(KEY), 'branch')], key);
  const LEGACY: FeeActor = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true };

  const addStudent = (actor: FeeActor, name: string, branch?: string) => students.create(actor, { class_id: classId, name, ...(branch ? { branch_id: branch } : {}) } as never);
  const names = async (actor: FeeActor) => (await students.findAll(actor, {} as never)).data.map((s) => s.name).sort();

  it('a student created by a branch user lands in that branch; by the Owner naming a branch, in it; by the Owner with none, in the whole institute', async () => {
    const a = await addStudent(HEAD_A(KEY.manage), 'Asha');
    const b = await addStudent(OWNER(KEY.manage, PB), 'Bina', PB);
    const w = await addStudent(OWNER(KEY.manage), 'Whole');
    expect([a.branch_id, b.branch_id, w.branch_id]).toEqual([branchA, branchB, null]);
  });

  it('a branch user sees only their branch; the other branch\'s head sees only theirs; the Owner sees everything including rows with no branch', async () => {
    await addStudent(HEAD_A(KEY.manage), 'Asha');
    await addStudent(HEAD_B(KEY.manage), 'Bina');
    await prisma.feeStudent.create({ data: { institute_id: INSTITUTE, class_id: classId, name: 'Old (no branch)' } }); // from before branch-wise fees
    expect(await names(HEAD_A(KEY.view))).toEqual(['Asha']);
    expect(await names(HEAD_B(KEY.view))).toEqual(['Bina']);
    expect(await names(OWNER(KEY.view))).toEqual(['Asha', 'Bina', 'Old (no branch)']);
  });

  it('another branch\'s student (or a row with no branch) cannot be read or changed by id: 404', async () => {
    const b = await addStudent(HEAD_B(KEY.manage), 'Bina');
    const old = await prisma.feeStudent.create({ data: { institute_id: INSTITUTE, class_id: classId, name: 'Old' } });
    await expect(students.findOne(HEAD_A(KEY.view), b.student_id)).rejects.toMatchObject({ status: 404 });
    await expect(students.update(HEAD_A(KEY.manage), b.student_id, { name: 'Hijacked' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(students.findOne(HEAD_A(KEY.view), old.student_id)).rejects.toMatchObject({ status: 404 });
    expect((await prisma.feeStudent.findUniqueOrThrow({ where: { student_id: b.student_id } })).name).toBe('Bina');
  });

  it('a payment is recorded for the student of the user\'s own branch only, and stays in that branch', async () => {
    const a = await addStudent(HEAD_A(KEY.manage), 'Asha');
    const b = await addStudent(HEAD_B(KEY.manage), 'Bina');
    const pay = await payments.record(HEAD_A(KEY.record), { student_id: a.student_id, structure_id: structureId, amount_paid: 4000, payment_date: '2026-11-25', payment_mode: 'cash' } as never);
    expect(pay.branch_id).toBe(branchA);
    expect(pay.recorded_by).toBe(ME);
    await expect(payments.record(HEAD_A(KEY.record), { student_id: b.student_id, structure_id: structureId, amount_paid: 1, payment_date: '2026-11-25', payment_mode: 'cash' } as never)).rejects.toMatchObject({ status: 404 });
    expect(await prisma.feePayment.count()).toBe(1);
  });

  it('payments, receipts and balances follow the same branch rule', async () => {
    const a = await addStudent(HEAD_A(KEY.manage), 'Asha');
    const b = await addStudent(HEAD_B(KEY.manage), 'Bina');
    const pa = await payments.record(HEAD_A(KEY.record), { student_id: a.student_id, structure_id: structureId, amount_paid: 4000, payment_date: '2026-11-25', payment_mode: 'cash' } as never);
    const pb = await payments.record(HEAD_B(KEY.record), { student_id: b.student_id, structure_id: structureId, amount_paid: 6000, payment_date: '2026-11-25', payment_mode: 'cash' } as never);
    expect((await payments.findAll(HEAD_A(KEY.pview), {} as never)).data.map((p) => p.payment_id)).toEqual([pa.payment_id]);
    expect((await payments.findAll(OWNER(KEY.pview), {} as never)).data).toHaveLength(2);
    await expect(payments.findOne(HEAD_A(KEY.pview), pb.payment_id)).rejects.toMatchObject({ status: 404 });
    await expect(payments.balanceForStudent(HEAD_A(KEY.pview), b.student_id)).rejects.toMatchObject({ status: 404 });
    expect((await payments.balanceForStudent(HEAD_A(KEY.pview), a.student_id))[0]).toMatchObject({ paid: 4000, balance: 6000 });
  });

  it('the class-wise report of a branch user covers only their branch; the Owner\'s covers all', async () => {
    const a = await addStudent(HEAD_A(KEY.manage), 'Asha');
    const b = await addStudent(HEAD_B(KEY.manage), 'Bina');
    await payments.record(HEAD_A(KEY.record), { student_id: a.student_id, structure_id: structureId, amount_paid: 4000, payment_date: '2026-11-25', payment_mode: 'cash' } as never);
    await payments.record(HEAD_B(KEY.record), { student_id: b.student_id, structure_id: structureId, amount_paid: 6000, payment_date: '2026-11-25', payment_mode: 'cash' } as never);
    expect((await reports.classWise(HEAD_A(KEY.report), '2026-27')).totals).toMatchObject({ student_count: 1, required: 10000, collected: 4000 });
    expect((await reports.classWise(HEAD_B(KEY.report), '2026-27')).totals).toMatchObject({ student_count: 1, collected: 6000 });
    expect((await reports.classWise(OWNER(KEY.report), '2026-27')).totals).toMatchObject({ student_count: 2, required: 20000, collected: 10000 });
  });

  it('a user whose role covers two branches must choose one when creating (422); naming one works', async () => {
    const both = (key: string) => platformActor([grant([PA, PB], Object.values(KEY), 'branch')], key);
    await expect(addStudent(both(KEY.manage), 'X')).rejects.toMatchObject({ status: 422, response: { error: 'BRANCH_REQUIRED' } });
    const named = await addStudent(platformActor([grant([PA, PB], Object.values(KEY), 'branch')], KEY.manage, PB), 'Y', PB);
    expect(named.branch_id).toBe(branchB);
    expect(await names(both(KEY.view))).toEqual(['Y']);
  });

  it('a CLOSED branch is read-only: no new student, no payment, no edit; everything is still readable', async () => {
    const a = await addStudent(HEAD_A(KEY.manage), 'Asha');
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(addStudent(HEAD_A(KEY.manage), 'Late')).rejects.toMatchObject({ status: 422, response: { error: 'BRANCH_CLOSED' } });
    await expect(payments.record(HEAD_A(KEY.record), { student_id: a.student_id, structure_id: structureId, amount_paid: 1, payment_date: '2026-11-25', payment_mode: 'cash' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(students.update(HEAD_A(KEY.manage), a.student_id, { name: 'X' } as never)).rejects.toMatchObject({ status: 422 });
    expect(await names(HEAD_A(KEY.view))).toEqual(['Asha']);
  });

  it('the existing Fees login is UNCHANGED: the whole institute, no branch filter; a student it creates belongs to the whole institute', async () => {
    const a = await addStudent(HEAD_A(KEY.manage), 'Asha');
    await addStudent(HEAD_B(KEY.manage), 'Bina');
    const own = await addStudent(LEGACY, 'Legacy');
    expect(own.branch_id).toBeNull();
    expect(await names(LEGACY)).toEqual(['Asha', 'Bina', 'Legacy']);
    const pay = await payments.record(LEGACY, { student_id: a.student_id, structure_id: structureId, amount_paid: 100, payment_date: '2026-11-25', payment_mode: 'cash' } as never);
    expect(pay.branch_id).toBe(branchA); // the payment still follows the student
  });

  it('another institute\'s rows are never reached, whatever the grants say', async () => {
    await prisma.feeStudent.create({ data: { institute_id: OTHER_INSTITUTE, class_id: classId, name: 'Foreign', branch_id: branchA } });
    expect(await names(OWNER(KEY.view))).toEqual([]);
    expect(await names(HEAD_A(KEY.view))).toEqual([]);
  });
});
