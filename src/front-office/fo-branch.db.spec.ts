import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { FrontOfficeAccessService } from './common/front-office-access.service';
import { FoActor, foScopeOf, platformFoActor } from './common/fo-actor';
import { EmployeesService } from './employees/employees.service';
import { VisitorLogsService } from './visitors/visitor-logs.service';
import { VisitorsService } from './visitors/visitors.service';

/**
 * Branch-wise Front Office (visitors, visits, people to meet) against a REAL PostgreSQL. A visitor, a visit and a person to meet
 * belong to one branch; a branch user sees and changes only their branch; the Owner (the whole institute) sees all, including
 * rows with no branch (everything from before); a module login (the existing Front Office login) is unchanged. OFF unless
 * ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL database whose name ends in _test. Prepare with:
 *   ERP_TEST_DATABASE_URL='postgres://...:5440/erp_fees_test?schema=erp' npx jest --runInBand src/front-office/fo-branch.db.spec.ts
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-fo-1';
const OTHER_INSTITUTE = 'inst-fo-2';
const PA = 'c5b7e1f4-9a36-4da8-b2ce-3f40516a7c8e'; // platform branch ids
const PB = 'f03d5a82-b71c-4c4e-d9f6-ae2f813c4d5b';
const ME = 'lms_coaching:8b3e4f2a-5d9c-4e7a-9a43-7c6f9daeb132';

suite('front office (visitors, visits, people to meet), branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let visitors: VisitorsService;
  let logs: VisitorLogsService;
  let employees: EmployeesService;
  let access: FrontOfficeAccessService;
  let branchA = '';
  let branchB = '';
  let departmentId = 0;
  let badge = 0;
  const audit = { log: jest.fn(async () => undefined) };
  const numbering = { generateNextNumber: jest.fn(async () => `BADGE-${++badge}`) };
  const notifications = { send: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    visitors = new VisitorsService(prisma as never, audit as never, gate);
    logs = new VisitorLogsService(prisma as never, audit as never, numbering as never, notifications as never, visitors, gate);
    employees = new EmployeesService(prisma as never, audit as never, gate);
    access = new FrontOfficeAccessService(prisma as never);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['front_office_visitor_logs', 'front_office_appointments', 'front_office_visitors', 'front_office_availability_slots', 'front_office_employees', 'front_office_departments']) {
      await prisma.$executeRawUnsafe(`TRUNCATE ${t} RESTART IDENTITY CASCADE`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id IN ('${INSTITUTE}','${OTHER_INSTITUTE}'))`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id IN ('${INSTITUTE}','${OTHER_INSTITUTE}')`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'FO Test', source: 'PLATFORM', edition: 'COACHING' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    departmentId = (await prisma.frontOfficeDepartment.create({ data: { institute_id: INSTITUTE, name: 'Admissions' } })).department_id;
    audit.log.mockClear();
    notifications.send.mockClear();
  });

  /** A platform actor as the guard would leave it: grants, the branch map, and the key the route asked for. */
  const platformActor = (grants: Grant[], key: string, named?: string): FoActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const accessToken: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'COACHING', mods: ['erp.front_office'],
      grants, key, effectiveScope: 'all', branch: named ? branches.get(named)! : null, branches,
    };
    return platformFoActor({ platformAccess: accessToken });
  };
  const K = { view: 'erp.front_office.visitor.view', manage: 'erp.front_office.visitor.manage', sens: 'erp.front_office.visitor.view_sensitive', eview: 'erp.front_office.employee.view', emanage: 'erp.front_office.employee.manage' };
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const DESK = [K.view, K.manage, K.eview, K.emanage]; // no ID-proof view
  const OWNER = (key: string, named?: string) => platformActor([grant(['*'], [...DESK, K.sens], 'all')], key, named);
  const HEAD_A = (key: string) => platformActor([grant([PA], [...DESK, K.sens], 'branch')], key);
  const HEAD_B = (key: string) => platformActor([grant([PB], [...DESK, K.sens], 'branch')], key);
  const DESK_A = (key: string) => platformActor([grant([PA], DESK, 'branch')], key);
  const LEGACY: FoActor = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true };

  const addVisitor = (actor: FoActor, name: string, phone?: string, branch?: string) =>
    visitors.create(INSTITUTE, { full_name: name, ...(phone ? { phone } : {}), ...(branch ? { branch_id: branch } : {}) } as never, actor.eddva_user_id, false, actor);
  const visitorNames = async (actor: FoActor) => (await visitors.findAll(INSTITUTE, {}, false, actor.eddva_user_id, actor)).data.map((v) => v.full_name).sort();
  const addEmployee = (actor: FoActor, name: string, email?: string) => employees.create(INSTITUTE, { name, department_id: departmentId, ...(email ? { email } : {}) } as never, actor.eddva_user_id, actor);
  const checkIn = (actor: FoActor, visitorId: number, hostId: number) => logs.checkIn(INSTITUTE, { visitor_id: visitorId, host_employee_id: hostId, purpose: 'Meeting' } as never, actor.eddva_user_id, actor);

  it('a visitor created by a branch user lands in that branch; by the Owner naming a branch, in it; by the Owner with none, in the whole institute', async () => {
    const a = await addVisitor(HEAD_A(K.manage), 'Asha');
    const b = await addVisitor(OWNER(K.manage, PB), 'Bina', undefined, PB);
    const w = await addVisitor(OWNER(K.manage), 'Whole');
    const rows = await prisma.frontOfficeVisitor.findMany({ orderBy: { visitor_id: 'asc' } });
    expect(rows.map((r) => r.branch_id)).toEqual([branchA, branchB, null]);
    expect([a.full_name, b.full_name, w.full_name]).toEqual(['Asha', 'Bina', 'Whole']);
  });

  it('a branch user sees only their branch; the Owner sees everything including rows with no branch', async () => {
    await addVisitor(HEAD_A(K.manage), 'Asha');
    await addVisitor(HEAD_B(K.manage), 'Bina');
    await prisma.frontOfficeVisitor.create({ data: { institute_id: INSTITUTE, full_name: 'Old (no branch)' } });
    expect(await visitorNames(HEAD_A(K.view))).toEqual(['Asha']);
    expect(await visitorNames(HEAD_B(K.view))).toEqual(['Bina']);
    expect(await visitorNames(OWNER(K.view))).toEqual(['Asha', 'Bina', 'Old (no branch)']);
  });

  it("another branch's visitor (or one with no branch) cannot be read, edited, or have its visits listed by id: 404", async () => {
    const b = await addVisitor(HEAD_B(K.manage), 'Bina');
    const old = await prisma.frontOfficeVisitor.create({ data: { institute_id: INSTITUTE, full_name: 'Old' } });
    const head = HEAD_A(K.view);
    await expect(visitors.findOne(INSTITUTE, b.visitor_id, false, undefined, head)).rejects.toMatchObject({ status: 404 });
    await expect(visitors.update(INSTITUTE, b.visitor_id, { full_name: 'Hijacked' } as never, undefined, false, HEAD_A(K.manage))).rejects.toMatchObject({ status: 404 });
    await expect(visitors.getVisits(INSTITUTE, b.visitor_id, head)).rejects.toMatchObject({ status: 404 });
    await expect(visitors.findOne(INSTITUTE, old.visitor_id, false, undefined, head)).rejects.toMatchObject({ status: 404 });
    expect((await prisma.frontOfficeVisitor.findUniqueOrThrow({ where: { visitor_id: b.visitor_id } })).full_name).toBe('Bina');
  });

  it('the same phone number can be a visitor in two branches; inside one branch it is a duplicate (409)', async () => {
    await addVisitor(HEAD_A(K.manage), 'Asha', '9000000001');
    await expect(addVisitor(HEAD_A(K.manage), 'Asha again', '9000000001')).rejects.toMatchObject({ status: 409 });
    await expect(addVisitor(HEAD_B(K.manage), 'Same person at B', '9000000001')).resolves.toMatchObject({ full_name: 'Same person at B' });
    expect(await prisma.frontOfficeVisitor.count()).toBe(2);
  });

  it("the ID proof number is shown only to a person who holds the 'view ID proof' key", async () => {
    expect(await access.hasPermission(HEAD_A(K.view), 'visitors', 'sensitive_view')).toBe(true);
    expect(await access.hasPermission(DESK_A(K.view), 'visitors', 'sensitive_view')).toBe(false);
    expect(await access.hasPermission(DESK_A(K.view), 'visitors', 'read')).toBe(false); // not a key a platform token stands in for
  });

  it('a person to meet is created in the branch of whoever adds them, listed per branch, and cannot be edited from another branch', async () => {
    const ea = await addEmployee(HEAD_A(K.emanage), 'Meera', 'meera@x.test');
    await addEmployee(HEAD_B(K.emanage), 'Ravi', 'ravi@x.test');
    const names = async (actor: FoActor) => (await employees.findAll(INSTITUTE, {}, actor)).data.map((e) => e.name).sort();
    expect(await names(HEAD_A(K.eview))).toEqual(['Meera']);
    expect(await names(OWNER(K.eview))).toEqual(['Meera', 'Ravi']);
    expect((await prisma.frontOfficeEmployee.findUniqueOrThrow({ where: { employee_id: ea.employee_id } })).branch_id).toBe(branchA);
    const eb = (await prisma.frontOfficeEmployee.findFirstOrThrow({ where: { name: 'Ravi' } })).employee_id;
    await expect(employees.findOne(INSTITUTE, eb, HEAD_A(K.eview))).rejects.toMatchObject({ status: 404 });
    await expect(employees.update(INSTITUTE, eb, { name: 'Hijacked' } as never, undefined, HEAD_A(K.emanage))).rejects.toMatchObject({ status: 404 });
  });

  it("check-in: a head checks in their own branch's visitor to see their own branch's person; the visit stays in that branch", async () => {
    const v = await addVisitor(HEAD_A(K.manage), 'Asha');
    const e = await addEmployee(HEAD_A(K.emanage), 'Meera');
    const log = await checkIn(HEAD_A(K.manage), v.visitor_id, e.employee_id);
    expect(log.branch_id).toBe(branchA);
    expect(log.status).toBe('checked_in');
  });

  it("check-in refuses another branch's visitor, another branch's person to meet and another branch's appointment (404)", async () => {
    const va = await addVisitor(HEAD_A(K.manage), 'Asha');
    const vb = await addVisitor(HEAD_B(K.manage), 'Bina');
    const ea = await addEmployee(HEAD_A(K.emanage), 'Meera');
    const eb = await addEmployee(HEAD_B(K.emanage), 'Ravi');
    await expect(checkIn(HEAD_A(K.manage), vb.visitor_id, ea.employee_id)).rejects.toMatchObject({ status: 404 });
    await expect(checkIn(HEAD_A(K.manage), va.visitor_id, eb.employee_id)).rejects.toMatchObject({ status: 404 });
    const appt = await prisma.frontOfficeAppointment.create({
      data: { institute_id: INSTITUTE, branch_id: branchB, visitor_id: vb.visitor_id, visitor_name: 'Bina', host_employee_id: eb.employee_id, department_id: departmentId, appointment_date: new Date('2026-12-01'), start_time: new Date('2026-12-01T10:00:00Z'), end_time: new Date('2026-12-01T10:30:00Z'), status: 'scheduled' } as never,
    });
    await expect(logs.checkIn(INSTITUTE, { appointment_id: appt.appointment_id } as never, undefined, HEAD_A(K.manage))).rejects.toMatchObject({ status: 404 });
    expect(await prisma.frontOfficeVisitorLog.count()).toBe(0);
  });

  it('visits: listed, found by id and checked out per branch; another branch\'s visit is 404', async () => {
    const va = await addVisitor(HEAD_A(K.manage), 'Asha');
    const vb = await addVisitor(HEAD_B(K.manage), 'Bina');
    const ea = await addEmployee(HEAD_A(K.emanage), 'Meera');
    const eb = await addEmployee(HEAD_B(K.emanage), 'Ravi');
    const la = await checkIn(HEAD_A(K.manage), va.visitor_id, ea.employee_id);
    const lb = await checkIn(HEAD_B(K.manage), vb.visitor_id, eb.employee_id);
    const ids = async (actor: FoActor) => (await logs.findAll(INSTITUTE, {}, {}, actor)).data.map((l) => l.log_id).sort();
    expect(await ids(HEAD_A(K.view))).toEqual([la.log_id]);
    expect(await ids(OWNER(K.view))).toEqual([la.log_id, lb.log_id].sort());
    expect((await logs.findActive(INSTITUTE, HEAD_B(K.view))).map((l) => l.log_id)).toEqual([lb.log_id]);
    await expect(logs.findOne(INSTITUTE, lb.log_id, HEAD_A(K.view))).rejects.toMatchObject({ status: 404 });
    await expect(logs.checkOut(INSTITUTE, lb.log_id, {} as never, undefined, HEAD_A(K.manage))).rejects.toMatchObject({ status: 404 });
    expect((await logs.checkOut(INSTITUTE, la.log_id, {} as never, undefined, HEAD_A(K.manage))).status).toBe('checked_out');
    expect((await prisma.frontOfficeVisitorLog.findUniqueOrThrow({ where: { log_id: lb.log_id } })).status).toBe('checked_in');
  });

  it('a user whose role covers two branches must choose one when adding a visitor (422); naming one works', async () => {
    const both = (key: string) => platformActor([grant([PA, PB], DESK, 'branch')], key);
    await expect(addVisitor(both(K.manage), 'X')).rejects.toMatchObject({ status: 422, response: { error: 'BRANCH_REQUIRED' } });
    const named = await addVisitor(platformActor([grant([PA, PB], DESK, 'branch')], K.manage, PB), 'Y', undefined, PB);
    expect((await prisma.frontOfficeVisitor.findUniqueOrThrow({ where: { visitor_id: named.visitor_id } })).branch_id).toBe(branchB);
  });

  it('a CLOSED branch is read-only: no new visitor, visit, check-out or edit; everything is still readable', async () => {
    const v = await addVisitor(HEAD_A(K.manage), 'Asha');
    const e = await addEmployee(HEAD_A(K.emanage), 'Meera');
    const l = await checkIn(HEAD_A(K.manage), v.visitor_id, e.employee_id);
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(addVisitor(HEAD_A(K.manage), 'Late')).rejects.toMatchObject({ status: 422, response: { error: 'BRANCH_CLOSED' } });
    await expect(visitors.update(INSTITUTE, v.visitor_id, { full_name: 'X' } as never, undefined, false, HEAD_A(K.manage))).rejects.toMatchObject({ status: 422 });
    await expect(logs.checkOut(INSTITUTE, l.log_id, {} as never, undefined, HEAD_A(K.manage))).rejects.toMatchObject({ status: 422 });
    await expect(addEmployee(HEAD_A(K.emanage), 'Late')).rejects.toMatchObject({ status: 422 });
    await expect(employees.update(INSTITUTE, e.employee_id, { name: 'X' } as never, undefined, HEAD_A(K.emanage))).rejects.toMatchObject({ status: 422 });
    expect(await visitorNames(HEAD_A(K.view))).toEqual(['Asha']);
  });

  it('the existing Front Office login is UNCHANGED: the whole institute, no branch filter, duplicates looked for institute-wide; what it creates has no branch', async () => {
    await addVisitor(HEAD_A(K.manage), 'Asha', '9000000002');
    await addVisitor(HEAD_B(K.manage), 'Bina');
    const own = await addVisitor(LEGACY, 'Legacy');
    expect((await prisma.frontOfficeVisitor.findUniqueOrThrow({ where: { visitor_id: own.visitor_id } })).branch_id).toBeNull();
    expect(await visitorNames(LEGACY)).toEqual(['Asha', 'Bina', 'Legacy']);
    await expect(addVisitor(LEGACY, 'Same phone', '9000000002')).rejects.toMatchObject({ status: 409 }); // institute-wide, as before
    expect(foScopeOf(LEGACY, 'FrontOfficeVisitor')).toEqual({});
  });

  it("another institute's rows are never reached, whatever the grants say", async () => {
    await prisma.frontOfficeVisitor.create({ data: { institute_id: OTHER_INSTITUTE, full_name: 'Foreign', branch_id: branchA } });
    expect(await visitorNames(OWNER(K.view))).toEqual([]);
    expect(await visitorNames(HEAD_A(K.view))).toEqual([]);
  });
});
