import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { FoActor, platformFoActor } from './common/fo-actor';
import { AppointmentsService } from './appointments/appointments.service';
import { ComplaintsService } from './complaints/complaints.service';
import { EmployeesService } from './employees/employees.service';
import { EnquiriesService } from './enquiries/enquiries.service';
import { VisitorsService } from './visitors/visitors.service';

/**
 * Branch-wise Front Office, second slice (appointments, availability, enquiries, complaints) against a REAL PostgreSQL. Same rules
 * as the first slice: a record belongs to one branch; a branch user sees and changes only their branch; the Owner (the whole
 * institute) sees all, including rows with no branch; a closed branch is read-only; the module login is unchanged. OFF unless
 * ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-fo-3';
const OTHER_INSTITUTE = 'inst-fo-4';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const ME = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';

suite('front office second slice (appointments, enquiries, complaints), branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let visitors: VisitorsService;
  let employees: EmployeesService;
  let appointments: AppointmentsService;
  let enquiries: EnquiriesService;
  let complaints: ComplaintsService;
  let branchA = '';
  let branchB = '';
  let departmentId = 0;
  const audit = { log: jest.fn(async () => undefined) };
  const notifications = { send: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    visitors = new VisitorsService(prisma as never, audit as never, gate);
    employees = new EmployeesService(prisma as never, audit as never, gate);
    appointments = new AppointmentsService(prisma as never, audit as never, notifications as never, gate);
    enquiries = new EnquiriesService(prisma as never, audit as never, notifications as never, gate);
    complaints = new ComplaintsService(prisma as never, audit as never, notifications as never, gate);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['front_office_enquiry_followups', 'front_office_enquiries', 'front_office_complaint_updates', 'front_office_complaints', 'front_office_visitor_logs', 'front_office_appointments', 'front_office_visitors', 'front_office_availability_slots', 'front_office_employees', 'front_office_departments']) {
      await prisma.$executeRawUnsafe(`TRUNCATE ${t} RESTART IDENTITY CASCADE`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id IN ('${INSTITUTE}','${OTHER_INSTITUTE}'))`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id IN ('${INSTITUTE}','${OTHER_INSTITUTE}')`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'FO Test 2', source: 'PLATFORM', edition: 'COACHING' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    departmentId = (await prisma.frontOfficeDepartment.create({ data: { institute_id: INSTITUTE, name: 'Admissions' } })).department_id;
    audit.log.mockClear();
    notifications.send.mockClear();
  });

  const platformActor = (grants: Grant[], key: string, named?: string): FoActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'COACHING', mods: ['erp.front_office'],
      grants, key, effectiveScope: 'all', branch: named ? branches.get(named)! : null, branches,
    };
    return platformFoActor({ platformAccess: token });
  };
  const K = {
    vmanage: 'erp.front_office.visitor.manage', eview: 'erp.front_office.employee.view', emanage: 'erp.front_office.employee.manage',
    aview: 'erp.front_office.appointment.view', amanage: 'erp.front_office.appointment.manage',
    qview: 'erp.front_office.enquiry.view', qmanage: 'erp.front_office.enquiry.manage', qassign: 'erp.front_office.enquiry.assign',
    cview: 'erp.front_office.complaint.view', cmanage: 'erp.front_office.complaint.manage', cassign: 'erp.front_office.complaint.assign',
  };
  const ALL_KEYS = Object.values(K);
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const OWNER = (key: string) => platformActor([grant(['*'], ALL_KEYS, 'all')], key);
  const HEAD_A = (key: string) => platformActor([grant([PA], ALL_KEYS, 'branch')], key);
  const HEAD_B = (key: string) => platformActor([grant([PB], ALL_KEYS, 'branch')], key);
  const LEGACY: FoActor = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true };

  const addEmployee = (actor: FoActor, name: string) => employees.create(INSTITUTE, { name, department_id: departmentId } as never, actor.eddva_user_id, actor);
  const addVisitor = (actor: FoActor, name: string) => visitors.create(INSTITUTE, { full_name: name } as never, actor.eddva_user_id, false, actor);

  const book = (actor: FoActor, hostId: number, over: Record<string, unknown> = {}) =>
    appointments.create(INSTITUTE, { visitor_name: 'Guest', phone: '9000000099', host_employee_id: hostId, department_id: departmentId, appointment_date: '2026-12-01', start_time: '10:00', end_time: '10:30', purpose: 'Counselling', ...over } as never, actor.eddva_user_id, actor);
  const apptIds = async (actor: FoActor) => (await appointments.findAll(INSTITUTE, {}, {}, actor)).data.map((a) => a.appointment_id).sort();

  it("appointments: booked in the caller's branch against their own branch's person; listed, opened, changed and rescheduled per branch", async () => {
    const ea = await addEmployee(HEAD_A(K.emanage), 'Meera');
    const eb = await addEmployee(HEAD_B(K.emanage), 'Ravi');
    const aa = await book(HEAD_A(K.amanage), ea.employee_id);
    const ab = await book(HEAD_B(K.amanage), eb.employee_id);
    expect([aa.branch_id, ab.branch_id]).toEqual([branchA, branchB]);
    expect(await apptIds(HEAD_A(K.aview))).toEqual([aa.appointment_id]);
    expect(await apptIds(OWNER(K.aview))).toEqual([aa.appointment_id, ab.appointment_id].sort());
    await expect(book(HEAD_A(K.amanage), eb.employee_id, { start_time: '12:00', end_time: '12:30' })).rejects.toMatchObject({ status: 404 });
    await expect(appointments.findOne(INSTITUTE, ab.appointment_id, HEAD_A(K.aview))).rejects.toMatchObject({ status: 404 });
    await expect(appointments.confirm(INSTITUTE, ab.appointment_id, undefined, HEAD_A(K.amanage))).rejects.toMatchObject({ status: 404 });
    await expect(appointments.reschedule(INSTITUTE, ab.appointment_id, { appointment_date: '2026-12-02', start_time: '09:00', end_time: '09:30' } as never, undefined, HEAD_A(K.amanage))).rejects.toMatchObject({ status: 404 });
    await expect(appointments.reschedule(INSTITUTE, aa.appointment_id, { appointment_date: '2026-12-02', start_time: '09:00', end_time: '09:30', host_employee_id: eb.employee_id } as never, undefined, HEAD_A(K.amanage))).rejects.toMatchObject({ status: 404 });
    expect((await appointments.confirm(INSTITUTE, aa.appointment_id, undefined, HEAD_A(K.amanage))).status).toBe('confirmed');
    expect((await prisma.frontOfficeAppointment.findUniqueOrThrow({ where: { appointment_id: ab.appointment_id } })).status).toBe('scheduled');
  });

  it("appointments: conflicts and free slots are checked inside the branch; a booking for another branch's visitor is refused (404)", async () => {
    const ea = await addEmployee(HEAD_A(K.emanage), 'Meera');
    const eb = await addEmployee(HEAD_B(K.emanage), 'Ravi');
    await book(HEAD_A(K.amanage), ea.employee_id);
    await book(HEAD_B(K.amanage), eb.employee_id);
    const probe = (actor: FoActor, host: number) => appointments.checkConflicts(INSTITUTE, { host_employee_id: host, date: '2026-12-01', start_time: '10:00', end_time: '10:30' }, actor);
    expect((await probe(HEAD_A(K.aview), ea.employee_id)).has_conflict).toBe(true);
    expect((await probe(HEAD_A(K.aview), eb.employee_id)).has_conflict).toBe(false); // sees nothing of the other branch
    await expect(appointments.getAvailableSlots(INSTITUTE, eb.employee_id, '2026-12-01', HEAD_A(K.aview))).rejects.toMatchObject({ status: 404 });
    const vb = await addVisitor(HEAD_B(K.vmanage), 'Bina');
    await expect(book(HEAD_A(K.amanage), ea.employee_id, { visitor_id: vb.visitor_id, start_time: '14:00', end_time: '14:30' })).rejects.toMatchObject({ status: 404 });
  });

  it("availability slots: created in the person's branch, read per branch; another branch's slot cannot be created, changed or deleted (404)", async () => {
    const ea = await addEmployee(HEAD_A(K.emanage), 'Meera');
    const eb = await addEmployee(HEAD_B(K.emanage), 'Ravi');
    const slotB = await employees.createAvailabilitySlot(INSTITUTE, eb.employee_id, { date: '2026-12-01', start_time: '09:00', end_time: '12:00' } as never, HEAD_B(K.emanage));
    expect(slotB.branch_id).toBe(branchB);
    await expect(employees.createAvailabilitySlot(INSTITUTE, eb.employee_id, { date: '2026-12-01', start_time: '13:00', end_time: '14:00' } as never, HEAD_A(K.emanage))).rejects.toMatchObject({ status: 404 });
    await expect(employees.updateAvailabilitySlot(INSTITUTE, slotB.slot_id, { end_time: '11:00' } as never, HEAD_A(K.emanage))).rejects.toMatchObject({ status: 404 });
    await expect(employees.deleteAvailabilitySlot(INSTITUTE, slotB.slot_id, HEAD_A(K.emanage))).rejects.toMatchObject({ status: 404 });
    await expect(employees.getAvailability(INSTITUTE, eb.employee_id, undefined, HEAD_A(K.eview))).rejects.toMatchObject({ status: 404 });
    expect(await employees.getAvailability(INSTITUTE, ea.employee_id, undefined, HEAD_A(K.eview))).toEqual([]);
    expect(await prisma.frontOfficeAvailabilitySlot.count()).toBe(1);
  });

  const raise = (actor: FoActor, name: string, extra: Record<string, unknown> = {}) => enquiries.create(INSTITUTE, { enquirer_name: name, source: 'walk_in', category: 'admission', description: 'Fees?', ...extra } as never, actor.eddva_user_id, actor);
  const enquiryIds = async (actor: FoActor) => (await enquiries.findAll(INSTITUTE, {}, {}, actor)).data.map((e) => e.enquiry_id).sort();

  it("enquiries: created in the caller's branch, listed and opened per branch, follow-ups stay in the branch, assigning to another branch's person is 404", async () => {
    const ea = await addEmployee(HEAD_A(K.emanage), 'Meera');
    const eb = await addEmployee(HEAD_B(K.emanage), 'Ravi');
    const qa = await raise(HEAD_A(K.qmanage), 'Asha');
    const qb = await raise(HEAD_B(K.qmanage), 'Bina');
    expect([qa.branch_id, qb.branch_id]).toEqual([branchA, branchB]);
    expect(await enquiryIds(HEAD_A(K.qview))).toEqual([qa.enquiry_id]);
    expect(await enquiryIds(OWNER(K.qview))).toEqual([qa.enquiry_id, qb.enquiry_id].sort());
    await expect(enquiries.findOne(INSTITUTE, qb.enquiry_id, HEAD_A(K.qview))).rejects.toMatchObject({ status: 404 });
    await expect(enquiries.update(INSTITUTE, qb.enquiry_id, { description: 'x' } as never, undefined, HEAD_A(K.qmanage))).rejects.toMatchObject({ status: 404 });
    await expect(enquiries.assign(INSTITUTE, qa.enquiry_id, { assigned_to: eb.employee_id } as never, undefined, HEAD_A(K.qassign))).rejects.toMatchObject({ status: 404 });
    expect((await enquiries.assign(INSTITUTE, qa.enquiry_id, { assigned_to: ea.employee_id } as never, undefined, HEAD_A(K.qassign))).assigned_to).toBe(ea.employee_id);
    const f = await enquiries.createFollowup(INSTITUTE, qa.enquiry_id, { notes: 'Called', next_followup_date: '2099-01-01' } as never, undefined, HEAD_A(K.qmanage));
    expect(f.branch_id).toBe(branchA);
    await expect(enquiries.createFollowup(INSTITUTE, qb.enquiry_id, { notes: 'x' } as never, undefined, HEAD_A(K.qmanage))).rejects.toMatchObject({ status: 404 });
    await enquiries.createFollowup(INSTITUTE, qb.enquiry_id, { notes: 'Called B', next_followup_date: '2099-01-02' } as never, undefined, HEAD_B(K.qmanage));
    expect((await enquiries.upcomingFollowups(INSTITUTE, 99999, HEAD_A(K.qview))).map((x) => x.followup_id)).toEqual([f.followup_id]);
    expect(await enquiries.upcomingFollowups(INSTITUTE, 99999, OWNER(K.qview))).toHaveLength(2);
    await expect(enquiries.listFollowups(INSTITUTE, qb.enquiry_id, HEAD_A(K.qview))).rejects.toMatchObject({ status: 404 });
    await expect(enquiries.history(INSTITUTE, qb.enquiry_id, HEAD_A(K.qview))).rejects.toMatchObject({ status: 404 });
  });

  const complain = (actor: FoActor, name: string, extra: Record<string, unknown> = {}) => complaints.create(INSTITUTE, { complainant_name: name, category: 'facilities', description: 'Fan broken', ...extra } as never, actor.eddva_user_id, actor);
  const complaintIds = async (actor: FoActor) => (await complaints.findAll(INSTITUTE, {}, {}, actor)).data.map((c) => c.complaint_id).sort();

  it("complaints: created in the caller's branch with a timeline in the branch; listed, changed, escalated and updated per branch", async () => {
    const ea = await addEmployee(HEAD_A(K.emanage), 'Meera');
    const eb = await addEmployee(HEAD_B(K.emanage), 'Ravi');
    const ca = await complain(HEAD_A(K.cmanage), 'Asha');
    const cb = await complain(HEAD_B(K.cmanage), 'Bina');
    expect([ca.branch_id, cb.branch_id]).toEqual([branchA, branchB]);
    expect((await prisma.frontOfficeComplaintUpdate.findMany({ where: { complaint_id: ca.complaint_id } })).map((u) => u.branch_id)).toEqual([branchA]);
    expect(await complaintIds(HEAD_A(K.cview))).toEqual([ca.complaint_id]);
    expect(await complaintIds(OWNER(K.cview))).toEqual([ca.complaint_id, cb.complaint_id].sort());
    await expect(complaints.findOne(INSTITUTE, cb.complaint_id, HEAD_A(K.cview))).rejects.toMatchObject({ status: 404 });
    await expect(complaints.changeStatus(INSTITUTE, cb.complaint_id, { status: 'in_progress' } as never, undefined, HEAD_A(K.cmanage))).rejects.toMatchObject({ status: 404 });
    await expect(complaints.escalate(INSTITUTE, ca.complaint_id, { to_employee_id: eb.employee_id } as never, undefined, HEAD_A(K.cassign))).rejects.toMatchObject({ status: 404 });
    const esc = await complaints.escalate(INSTITUTE, ca.complaint_id, { to_employee_id: ea.employee_id } as never, undefined, HEAD_A(K.cassign));
    expect(esc.assigned_to).toBe(ea.employee_id);
    const upd = await complaints.addUpdate(INSTITUTE, ca.complaint_id, { notes: 'Looking into it' } as never, undefined, HEAD_A(K.cmanage));
    expect(upd.branch_id).toBe(branchA);
    await expect(complaints.addUpdate(INSTITUTE, cb.complaint_id, { notes: 'x' } as never, undefined, HEAD_A(K.cmanage))).rejects.toMatchObject({ status: 404 });
    await expect(complaints.listUpdates(INSTITUTE, cb.complaint_id, HEAD_A(K.cview))).rejects.toMatchObject({ status: 404 });
  });

  it('a CLOSED branch is read-only for appointments, enquiries and complaints too; everything is still readable', async () => {
    const ea = await addEmployee(HEAD_A(K.emanage), 'Meera');
    const aa = await book(HEAD_A(K.amanage), ea.employee_id);
    const qa = await raise(HEAD_A(K.qmanage), 'Asha');
    const ca = await complain(HEAD_A(K.cmanage), 'Asha');
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(book(HEAD_A(K.amanage), ea.employee_id, { start_time: '15:00', end_time: '15:30' })).rejects.toMatchObject({ status: 422, response: { error: 'BRANCH_CLOSED' } });
    await expect(appointments.cancel(INSTITUTE, aa.appointment_id, {} as never, undefined, HEAD_A(K.amanage))).rejects.toMatchObject({ status: 422 });
    await expect(raise(HEAD_A(K.qmanage), 'Late')).rejects.toMatchObject({ status: 422 });
    await expect(enquiries.changeStatus(INSTITUTE, qa.enquiry_id, { status: 'closed' } as never, undefined, HEAD_A(K.qmanage))).rejects.toMatchObject({ status: 422 });
    await expect(complain(HEAD_A(K.cmanage), 'Late')).rejects.toMatchObject({ status: 422 });
    await expect(complaints.changePriority(INSTITUTE, ca.complaint_id, { priority: 'high' } as never, undefined, HEAD_A(K.cmanage))).rejects.toMatchObject({ status: 422 });
    expect(await apptIds(HEAD_A(K.aview))).toEqual([aa.appointment_id]);
    expect(await enquiryIds(HEAD_A(K.qview))).toEqual([qa.enquiry_id]);
    expect(await complaintIds(HEAD_A(K.cview))).toEqual([ca.complaint_id]);
  });

  it('the existing Front Office login still sees the whole institute for appointments, enquiries and complaints, and what it creates has no branch', async () => {
    const ea = await addEmployee(HEAD_A(K.emanage), 'Meera');
    await book(HEAD_A(K.amanage), ea.employee_id);
    await raise(HEAD_B(K.qmanage), 'Bina');
    const own = await raise(LEGACY, 'Legacy enquiry');
    expect(own.branch_id).toBeNull();
    expect(await apptIds(LEGACY)).toHaveLength(1);
    expect(await enquiryIds(LEGACY)).toHaveLength(2);
    expect((await complain(LEGACY, 'Legacy complaint')).branch_id).toBeNull();
  });
});
