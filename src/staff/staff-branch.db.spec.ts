import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { DashboardService } from './dashboard/dashboard.service';
import { StaffMembersService } from './directory/staff-members.service';
import { HrActor, platformHrActor, staffScopeOf, viaStaff } from './common/hr-actor';
import { LeaveApplicationsService } from './leave-applications/leave-applications.service';
import { LeaveBalancesService } from './leave-balances/leave-balances.service';
import { PayrollRunsService } from './payroll/payroll-runs.service';
import { SalaryStructuresService } from './payroll/salary-structures.service';

/**
 * Branch-wise Staff / HR against a REAL PostgreSQL. A staff member belongs to one (main) branch; their leave, salary and payslips
 * follow them. A branch user sees and changes only their branch; the Owner (the whole institute) sees all, including rows with no
 * branch (everything from before); a module login (the existing Staff login) is unchanged. OFF unless ERP_TEST_DATABASE_URL is
 * set; refuses anything but a LOCAL database whose name ends in _test (it empties the staff tables and test tenants). Prepare with:
 *   createdb erp_fees_test ; DATABASE_URL='postgres://...:5440/erp_fees_test?schema=erp' npx prisma migrate deploy
 *   ERP_TEST_DATABASE_URL='postgres://...:5440/erp_fees_test?schema=erp' npx jest --runInBand src/staff/staff-branch.db.spec.ts
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-hr-1';
const OTHER_INSTITUTE = 'inst-hr-2';
const PA = 'b4a6d0e3-8f25-4c97-a1bd-2e3f405a6b7d'; // platform branch ids
const PB = 'e92c4f71-a60b-4b3d-c8e5-9d1f702b3c4a';
const ME = 'lms_coaching:7a2d3e1f-4c8b-4d69-8f32-6b5e8c9da021';

suite('staff / HR, branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let members: StaffMembersService;
  let leave: LeaveApplicationsService;
  let balances: LeaveBalancesService;
  let salaries: SalaryStructuresService;
  let payroll: PayrollRunsService;
  let dashboard: DashboardService;
  let branchA = '';
  let branchB = '';
  let leaveTypeId = 0;
  let seq = 0;
  const audit = { log: jest.fn(async () => undefined) };
  const notifications = { notify: jest.fn(async () => undefined) };
  const autoPosting = { postPayrollDisbursement: jest.fn(async () => undefined) };
  const lmsSync = { trigger: jest.fn(), pushDepartment: jest.fn(), pushStatus: jest.fn() };
  const numbering = { next: jest.fn(async () => `STF/${++seq}`) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    balances = new LeaveBalancesService(prisma as never);
    members = new StaffMembersService(prisma as never, audit as never, numbering as never, balances, lmsSync as never, gate);
    leave = new LeaveApplicationsService(prisma as never, audit as never, notifications as never, gate);
    salaries = new SalaryStructuresService(prisma as never, audit as never, gate);
    payroll = new PayrollRunsService(prisma as never, audit as never, autoPosting as never, notifications as never);
    dashboard = new DashboardService(prisma as never);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['staff_payslips', 'staff_payroll_runs', 'staff_salary_structures', 'staff_leave_applications', 'staff_leave_balances', 'staff_leave_types', 'staff_members', 'staff_departments']) {
      await prisma.$executeRawUnsafe(`TRUNCATE ${t} RESTART IDENTITY CASCADE`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id IN ('${INSTITUTE}','${OTHER_INSTITUTE}'))`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id IN ('${INSTITUTE}','${OTHER_INSTITUTE}')`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'HR Test', source: 'PLATFORM', edition: 'COACHING' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    leaveTypeId = (await prisma.leaveType.create({ data: { institute_id: INSTITUTE, name: 'Casual', code: 'CL', annual_quota_days: 12, is_paid: true } })).leave_type_id;
    audit.log.mockClear();
    notifications.notify.mockClear();
    autoPosting.postPayrollDisbursement.mockClear();
  });

  /** A platform actor as the guard would leave it: grants, the branch map, and the key the route asked for. */
  const platformActor = (grants: Grant[], key: string, named?: string): HrActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const access: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'COACHING', mods: ['erp.hr'],
      grants, key, effectiveScope: 'all', branch: named ? branches.get(named)! : null, branches,
    };
    return platformHrActor({ platformAccess: access });
  };
  const K = { view: 'erp.hr.member.view', manage: 'erp.hr.member.manage', lview: 'erp.hr.leave.view', apply: 'erp.hr.leave.apply', decide: 'erp.hr.leave.decide', sview: 'erp.hr.salary.view', smanage: 'erp.hr.salary.manage', pview: 'erp.hr.payroll.view', prun: 'erp.hr.payroll.run' };
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const BRANCHABLE = [K.view, K.manage, K.lview, K.apply, K.decide, K.sview, K.smanage, K.pview];

  const OWNER = (key: string, named?: string) => platformActor([grant(['*'], [...BRANCHABLE, K.prun], 'all')], key, named);
  const HEAD_A = (key: string) => platformActor([grant([PA], BRANCHABLE, 'branch')], key);
  const HEAD_B = (key: string) => platformActor([grant([PB], BRANCHABLE, 'branch')], key);
  const LEGACY: HrActor = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true };

  const addStaff = (actor: HrActor, name: string, branch?: string) =>
    members.create(actor, { staff_type: 'teaching', full_name: name, designation: 'Teacher', date_of_joining: '2026-06-01', ...(branch ? { branch_id: branch } : {}) } as never);
  const names = async (actor: HrActor) => (await members.findAll(INSTITUTE, {} as never, staffScopeOf(actor))).data.map((s) => s.full_name).sort();
  const apply = (actor: HrActor, staffId: number, from = '2026-12-01', to = '2026-12-02') => leave.apply(actor, { staff_id: staffId, leave_type_id: leaveTypeId, from_date: from, to_date: to } as never);
  const structure = (actor: HrActor, staffId: number) => salaries.create(actor, { staff_id: staffId, basic_salary: 30000, effective_from: '2026-01-01' } as never);

  it('a staff member created by a branch user lands in that branch; by the Owner naming a branch, in it; by the Owner with none, in the whole institute', async () => {
    const a = await addStaff(HEAD_A(K.manage), 'Asha');
    const b = await addStaff(OWNER(K.manage, PB), 'Bina', PB);
    const w = await addStaff(OWNER(K.manage), 'Whole');
    expect([a.branch_id, b.branch_id, w.branch_id]).toEqual([branchA, branchB, null]);
  });

  it('a branch user sees only their branch; the other head only theirs; the Owner sees everything including rows with no branch', async () => {
    await addStaff(HEAD_A(K.manage), 'Asha');
    await addStaff(HEAD_B(K.manage), 'Bina');
    await prisma.staffMember.create({ data: { institute_id: INSTITUTE, staff_code: 'OLD-1', staff_type: 'teaching', full_name: 'Old (no branch)', designation: 'Teacher', date_of_joining: new Date('2020-01-01') } });
    expect(await names(HEAD_A(K.view))).toEqual(['Asha']);
    expect(await names(HEAD_B(K.view))).toEqual(['Bina']);
    expect(await names(OWNER(K.view))).toEqual(['Asha', 'Bina', 'Old (no branch)']);
  });

  it("another branch's staff member (or one with no branch) cannot be read, changed, relieved or reinstated by id: 404", async () => {
    const b = await addStaff(HEAD_B(K.manage), 'Bina');
    const old = await prisma.staffMember.create({ data: { institute_id: INSTITUTE, staff_code: 'OLD-2', staff_type: 'teaching', full_name: 'Old', designation: 'Teacher', date_of_joining: new Date('2020-01-01') } });
    const head = HEAD_A(K.manage);
    await expect(members.findOne(INSTITUTE, b.staff_id, staffScopeOf(head))).rejects.toMatchObject({ status: 404 });
    await expect(members.update(head, b.staff_id, { designation: 'Hijacked' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(members.relieve(head, b.staff_id, { relieved_on: '2026-11-25', status_reason: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(members.findOne(INSTITUTE, old.staff_id, staffScopeOf(head))).rejects.toMatchObject({ status: 404 });
    expect((await prisma.staffMember.findUniqueOrThrow({ where: { staff_id: b.staff_id } })).designation).toBe('Teacher');
  });

  it("leave: a head applies for their own branch's staff only; lists, ids and decisions follow the same rule; the Owner sees all", async () => {
    const a = await addStaff(HEAD_A(K.manage), 'Asha');
    const b = await addStaff(HEAD_B(K.manage), 'Bina');
    const la = await apply(HEAD_A(K.apply), a.staff_id);
    const lb = await apply(HEAD_B(K.apply), b.staff_id);
    await expect(apply(HEAD_A(K.apply), b.staff_id, '2026-12-10', '2026-12-11')).rejects.toMatchObject({ status: 404 });
    const list = async (actor: HrActor) => (await leave.findAll(INSTITUTE, {} as never, viaStaff(actor))).data.map((x) => x.application_id).sort();
    expect(await list(HEAD_A(K.lview))).toEqual([la.application_id]);
    expect(await list(HEAD_B(K.lview))).toEqual([lb.application_id]);
    expect(await list(OWNER(K.lview))).toEqual([la.application_id, lb.application_id].sort());
    await expect(leave.findOne(INSTITUTE, lb.application_id, viaStaff(HEAD_A(K.lview)))).rejects.toMatchObject({ status: 404 });
    await expect(leave.approve(HEAD_A(K.decide), lb.application_id)).rejects.toMatchObject({ status: 404 });
    expect((await leave.approve(HEAD_A(K.decide), la.application_id)).status).toBe('approved');
    expect((await prisma.leaveApplication.findUniqueOrThrow({ where: { application_id: lb.application_id } })).status).toBe('pending');
  });

  it('leave balances: listed and opened per branch', async () => {
    const a = await addStaff(HEAD_A(K.manage), 'Asha');
    const b = await addStaff(HEAD_B(K.manage), 'Bina');
    expect((await balances.findAll(INSTITUTE, {} as never, viaStaff(HEAD_A(K.lview)))).map((x) => x.staff_id)).toEqual([a.staff_id]);
    expect(await balances.findAll(INSTITUTE, {} as never, viaStaff(OWNER(K.lview)))).toHaveLength(2);
    await expect(balances.findForStaff(INSTITUTE, b.staff_id, undefined, staffScopeOf(HEAD_A(K.lview)))).rejects.toMatchObject({ status: 404 });
    expect(await balances.findForStaff(INSTITUTE, a.staff_id, undefined, staffScopeOf(HEAD_A(K.lview)))).toHaveLength(1);
  });

  it("salary structures: set and read only for the user's own branch's staff", async () => {
    const a = await addStaff(HEAD_A(K.manage), 'Asha');
    const b = await addStaff(HEAD_B(K.manage), 'Bina');
    await structure(HEAD_A(K.smanage), a.staff_id);
    await expect(structure(HEAD_A(K.smanage), b.staff_id)).rejects.toMatchObject({ status: 404 });
    await expect(salaries.findForStaff(INSTITUTE, b.staff_id, staffScopeOf(HEAD_A(K.sview)))).rejects.toMatchObject({ status: 404 });
    expect(await salaries.findForStaff(INSTITUTE, a.staff_id, staffScopeOf(HEAD_A(K.sview)))).toHaveLength(1);
    expect(await prisma.staffSalaryStructure.count()).toBe(1);
  });

  it('payroll: one run for the institute; a branch viewer sees only their branch\'s payslips; the Owner sees all', async () => {
    const a = await addStaff(HEAD_A(K.manage), 'Asha');
    const b = await addStaff(HEAD_B(K.manage), 'Bina');
    await structure(OWNER(K.smanage), a.staff_id);
    await structure(OWNER(K.smanage), b.staff_id);
    const run = await payroll.generate(OWNER(K.prun), { month: 11, year: 2026 } as never);
    expect((run as { payslips_created?: number }).payslips_created).toBe(2);
    const slips = async (actor: HrActor) => (await payroll.findOne(INSTITUTE, run.run_id, viaStaff(actor))).payslips.map((p) => p.staff_id).sort();
    expect(await slips(HEAD_A(K.pview))).toEqual([a.staff_id]);
    expect(await slips(HEAD_B(K.pview))).toEqual([b.staff_id]);
    expect(await slips(OWNER(K.pview))).toEqual([a.staff_id, b.staff_id].sort());
    expect((await payroll.finalize(OWNER(K.prun), run.run_id)).status).toBe('finalized'); // acts on the whole run: not narrowed
    await payroll.markPaid(OWNER(K.prun), run.run_id);
    expect(autoPosting.postPayrollDisbursement).toHaveBeenCalledTimes(2);
  });

  it('the dashboard counts only the caller\'s branch; the Owner\'s counts everything', async () => {
    await addStaff(HEAD_A(K.manage), 'Asha');
    await addStaff(HEAD_A(K.manage), 'Anil');
    await addStaff(HEAD_B(K.manage), 'Bina');
    expect(await dashboard.getSummary(INSTITUTE, staffScopeOf(HEAD_A(K.view)))).toMatchObject({ total_staff: 2, active_staff: 2 });
    expect(await dashboard.getSummary(INSTITUTE, staffScopeOf(HEAD_B(K.view)))).toMatchObject({ total_staff: 1 });
    expect(await dashboard.getSummary(INSTITUTE, staffScopeOf(OWNER(K.view)))).toMatchObject({ total_staff: 3 });
  });

  it('a user whose role covers two branches must choose one when adding staff (422); naming one works', async () => {
    const both = (key: string) => platformActor([grant([PA, PB], BRANCHABLE, 'branch')], key);
    await expect(addStaff(both(K.manage), 'X')).rejects.toMatchObject({ status: 422, response: { error: 'BRANCH_REQUIRED' } });
    const named = await addStaff(platformActor([grant([PA, PB], BRANCHABLE, 'branch')], K.manage, PB), 'Y', PB);
    expect(named.branch_id).toBe(branchB);
    expect(await names(both(K.view))).toEqual(['Y']);
  });

  it('a CLOSED branch is read-only: no new staff, no edit, no leave, no salary change; everything is still readable', async () => {
    const a = await addStaff(HEAD_A(K.manage), 'Asha');
    const l = await apply(HEAD_A(K.apply), a.staff_id);
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(addStaff(HEAD_A(K.manage), 'Late')).rejects.toMatchObject({ status: 422, response: { error: 'BRANCH_CLOSED' } });
    await expect(members.update(HEAD_A(K.manage), a.staff_id, { designation: 'X' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(apply(HEAD_A(K.apply), a.staff_id, '2026-12-20', '2026-12-21')).rejects.toMatchObject({ status: 422 });
    await expect(leave.approve(HEAD_A(K.decide), l.application_id)).rejects.toMatchObject({ status: 422 });
    await expect(structure(HEAD_A(K.smanage), a.staff_id)).rejects.toMatchObject({ status: 422 });
    expect(await names(HEAD_A(K.view))).toEqual(['Asha']);
  });

  it('the existing Staff login is UNCHANGED: the whole institute, no branch filter; staff it creates belong to the whole institute', async () => {
    const a = await addStaff(HEAD_A(K.manage), 'Asha');
    await addStaff(HEAD_B(K.manage), 'Bina');
    const own = await addStaff(LEGACY, 'Legacy');
    expect(own.branch_id).toBeNull();
    expect(await names(LEGACY)).toEqual(['Asha', 'Bina', 'Legacy']);
    expect(await leave.findAll(INSTITUTE, {} as never, viaStaff(LEGACY))).toMatchObject({ data: [] });
    const l = await apply(LEGACY, a.staff_id);
    expect((await leave.findAll(INSTITUTE, {} as never, viaStaff(LEGACY))).data.map((x) => x.application_id)).toEqual([l.application_id]);
    expect(staffScopeOf(LEGACY)).toEqual({});
    expect(viaStaff(LEGACY)).toEqual({});
  });

  it("another institute's rows are never reached, whatever the grants say", async () => {
    await prisma.staffMember.create({ data: { institute_id: OTHER_INSTITUTE, staff_code: 'F-1', staff_type: 'teaching', full_name: 'Foreign', designation: 'Teacher', date_of_joining: new Date('2020-01-01'), branch_id: branchA } });
    expect(await names(OWNER(K.view))).toEqual([]);
    expect(await names(HEAD_A(K.view))).toEqual([]);
  });
});
