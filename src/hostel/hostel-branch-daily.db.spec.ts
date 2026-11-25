import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { AttendanceService } from './attendance/attendance.service';
import { ComplaintsService } from './complaints/complaints.service';
import { HoActor, platformHoActor } from './common/ho-actor';
import { HostelAccessService } from './common/hostel-access.service';
import { HostelLookupService } from './common/hostel-lookup.service';
import { HostelNumberingService } from './common/hostel-numbering.service';
import { DisciplineService } from './discipline/discipline.service';
import { GatePassesService } from './gate-passes/gate-passes.service';
import { MessAttendanceService } from './mess/mess-attendance.service';
import { VisitorsService } from './visitors/visitors.service';

/**
 * Branch-wise Hostel, day-to-day records (gate passes, roll call, visitors, mess attendance, discipline, complaints) against a REAL
 * PostgreSQL. Each follows its resident (a complaint carries its own branch): a branch user sees and changes only their branch;
 * the other branch's is 404; a closed branch is read-only; the module login is unchanged. OFF unless ERP_TEST_DATABASE_URL is set;
 * refuses anything but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-ho-2';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const ME = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';

suite('hostel day-to-day records, branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let passes: GatePassesService;
  let attendance: AttendanceService;
  let visitors: VisitorsService;
  let mess: MessAttendanceService;
  let discipline: DisciplineService;
  let complaints: ComplaintsService;
  let branchA = '';
  let branchB = '';
  const audit = { log: jest.fn(async () => undefined) };
  const notifications = { notifyGuardian: jest.fn(async () => undefined), notifyStaff: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    const lookup = new HostelLookupService(prisma as never, gate);
    passes = new GatePassesService(prisma as never, lookup, new HostelNumberingService(prisma as never), audit as never, notifications as never);
    attendance = new AttendanceService(prisma as never, lookup, audit as never, notifications as never);
    visitors = new VisitorsService(prisma as never, lookup, new HostelAccessService(prisma as never), audit as never);
    mess = new MessAttendanceService(prisma as never, lookup, audit as never);
    discipline = new DisciplineService(prisma as never, lookup, audit as never);
    complaints = new ComplaintsService(prisma as never, lookup, audit as never, notifications as never);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['hostel_complaint_updates', 'hostel_complaints', 'hostel_discipline_records', 'hostel_mess_attendance', 'hostel_visitor_logs', 'hostel_attendance', 'hostel_gate_passes', 'hostel_room_allotments', 'hostel_residents', 'hostel_number_sequences']) {
      const col = t === 'hostel_complaint_updates' ? `complaint_id IN (SELECT complaint_id FROM hostel_complaints WHERE institute_id = '${INSTITUTE}')` : `institute_id = '${INSTITUTE}'`;
      await prisma.$executeRawUnsafe(`DELETE FROM ${t} WHERE ${col}`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id = '${INSTITUTE}')`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id = '${INSTITUTE}'`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Ho Test 2', source: 'PLATFORM', edition: 'SCHOOL' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    audit.log.mockClear();
  });

  const platformActor = (grants: Grant[], key: string): HoActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'SCHOOL', mods: ['erp.hostel'],
      grants, key, effectiveScope: 'all', branch: null, branches,
    };
    return platformHoActor({ platformAccess: token });
  };
  const K = 'erp.hostel.resident.view';
  const KEYS = ['erp.hostel.resident.view', 'erp.hostel.gate_pass.view', 'erp.hostel.gate_pass.manage', 'erp.hostel.gate_pass.approve', 'erp.hostel.attendance.view', 'erp.hostel.attendance.mark', 'erp.hostel.visitor.view', 'erp.hostel.visitor.manage', 'erp.hostel.mess.view', 'erp.hostel.mess.mark', 'erp.hostel.discipline.view', 'erp.hostel.discipline.manage', 'erp.hostel.complaint.view', 'erp.hostel.complaint.manage', 'erp.hostel.complaint.assign'];
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const OWNER = () => platformActor([grant(['*'], KEYS, 'all')], K);
  const HEAD_A = () => platformActor([grant([PA], KEYS, 'branch')], K);
  const HEAD_B = () => platformActor([grant([PB], KEYS, 'branch')], K);
  const LEGACY = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true } as HoActor;

  /** A resident straight in the database (the resident screens are tested in hostel-branch.db.spec.ts). */
  const resident = async (branch: string | null, ref: string) =>
    (await prisma.hostelResident.create({ data: { institute_id: INSTITUTE, branch_id: branch, student_ref: ref, student_name: `Student ${ref}`, gender: 'male', guardian_name: 'G', guardian_phone: '9000000001', admitted_on: new Date() } })).resident_id;
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const passDto = (residentId: number) => ({ resident_id: residentId, pass_type: 'day_outing', reason: 'Family visit', destination: 'Town', requested_out_at: inHours(1), expected_return_at: inHours(5) });

  it("gate passes: raised for the caller's own residents, listed per branch; the other branch's pass is 404 to open, approve and cancel", async () => {
    const ra = await resident(branchA, 'A1');
    const rb = await resident(branchB, 'B1');
    await expect(passes.create(HEAD_A(), passDto(rb) as never)).rejects.toMatchObject({ status: 404 });
    const pa = await passes.create(HEAD_A(), passDto(ra) as never);
    const pb = await passes.create(HEAD_B(), passDto(rb) as never);
    expect((await passes.findAll(HEAD_A(), {} as never)).data.map((p) => p.gate_pass_id)).toEqual([pa.gate_pass_id]);
    expect((await passes.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    expect((await passes.pending(HEAD_B(), {} as never)).data.map((p) => p.gate_pass_id)).toEqual([pb.gate_pass_id]);
    await expect(passes.findOne(HEAD_A(), pb.gate_pass_id)).rejects.toMatchObject({ status: 404 });
    await expect(passes.residentHistory(HEAD_A(), rb, {} as never)).resolves.toMatchObject({ data: [] });
    await expect(passes.approve(HEAD_A(), pb.gate_pass_id, 'ok')).rejects.toMatchObject({ status: 404 });
    await expect(passes.cancel(HEAD_A(), pb.gate_pass_id, 'x')).rejects.toMatchObject({ status: 404 });
    await expect(passes.scanOut(HEAD_A(), pb.gate_pass_id, {} as never)).rejects.toMatchObject({ status: 404 });
    expect((await passes.approve(HEAD_A(), pa.gate_pass_id, 'ok')).status).toBe('approved');
    expect((await prisma.hostelGatePass.findUniqueOrThrow({ where: { gate_pass_id: pb.gate_pass_id } })).status).toBe('pending');
  });

  it("roll call and mess attendance: marked for the caller's own residents only; bulk with another branch's resident is refused; lists, summary and edits are per branch", async () => {
    const ra = await resident(branchA, 'A1');
    const rb = await resident(branchB, 'B1');
    await expect(attendance.mark(HEAD_A(), { resident_id: rb, session: 'morning', status: 'present' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(attendance.bulk(HEAD_A(), { session: 'morning', entries: [{ resident_id: ra, status: 'present' }, { resident_id: rb, status: 'present' }] } as never)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'RESIDENTS_NOT_FOUND' }) });
    expect(await prisma.hostelAttendance.count({ where: { institute_id: INSTITUTE } })).toBe(0);
    const ma = await attendance.mark(HEAD_A(), { resident_id: ra, session: 'morning', status: 'absent' } as never);
    const mb = await attendance.mark(HEAD_B(), { resident_id: rb, session: 'morning', status: 'present' } as never);
    expect((await attendance.findAll(HEAD_A(), {} as never)).data.map((r) => r.attendance_id)).toEqual([ma.attendance_id]);
    expect((await attendance.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    expect((await attendance.summary(HEAD_B(), {} as never)).present).toBe(1);
    expect((await attendance.summary(OWNER(), {} as never)).total_marked).toBe(2);
    expect((await attendance.absences(HEAD_A(), {} as never)).data).toHaveLength(1);
    expect((await attendance.absences(HEAD_B(), {} as never)).data).toHaveLength(0);
    await expect(attendance.findOne(HEAD_A(), mb.attendance_id)).rejects.toMatchObject({ status: 404 });
    await expect(attendance.update(HEAD_A(), mb.attendance_id, { status: 'absent' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(attendance.residentHistory(HEAD_A(), rb, {} as never)).rejects.toMatchObject({ status: 404 });
    // mess attendance follows the same rules
    await expect(mess.mark(HEAD_A(), { resident_id: rb, meal_type: 'lunch', status: 'opted_in' } as never)).rejects.toMatchObject({ status: 404 });
    const meal = await mess.mark(HEAD_A(), { resident_id: ra, meal_type: 'lunch', status: 'opted_in' } as never);
    await mess.mark(HEAD_B(), { resident_id: rb, meal_type: 'lunch', status: 'opted_in' } as never);
    expect((await mess.findAll(HEAD_A(), {} as never)).data.map((r) => r.mess_attendance_id)).toEqual([meal.mess_attendance_id]);
    expect((await mess.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    await expect(mess.update(HEAD_B(), meal.mess_attendance_id, { status: 'opted_out' } as never)).rejects.toMatchObject({ status: 404 });
  });

  it("visitors and discipline follow the resident: the other branch's resident is 404 for logging a visit or an incident; lists are per branch", async () => {
    const ra = await resident(branchA, 'A1');
    const rb = await resident(branchB, 'B1');
    await expect(visitors.create(HEAD_A(), { resident_id: rb, visitor_name: 'Dad', relation: 'father' } as never)).rejects.toMatchObject({ status: 404 });
    const va = await visitors.create(HEAD_A(), { resident_id: ra, visitor_name: 'Dad', relation: 'father' } as never);
    const vb = await visitors.create(HEAD_B(), { resident_id: rb, visitor_name: 'Mum', relation: 'mother' } as never);
    expect((await visitors.findAll(HEAD_A(), {} as never)).data.map((v) => v.visitor_log_id)).toEqual([va.visitor_log_id]);
    expect((await visitors.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    await expect(visitors.findOne(HEAD_A(), vb.visitor_log_id)).rejects.toMatchObject({ status: 404 });
    await expect(visitors.checkout(HEAD_A(), vb.visitor_log_id)).rejects.toMatchObject({ status: 404 });
    expect((await visitors.checkout(HEAD_A(), va.visitor_log_id)).out_time).not.toBeNull();
    const inc = { incident_date: new Date().toISOString().slice(0, 10), category: 'misconduct', description: 'Noise after lights out', action_taken: 'warning' };
    await expect(discipline.create(HEAD_A(), rb, inc as never)).rejects.toMatchObject({ status: 404 });
    const da = await discipline.create(HEAD_A(), ra, inc as never);
    const db = await discipline.create(HEAD_B(), rb, inc as never);
    expect((await discipline.findAll(HEAD_A(), {} as never)).data.map((d) => d.record_id)).toEqual([da.record_id]);
    expect((await discipline.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    await expect(discipline.findOne(HEAD_A(), db.record_id)).rejects.toMatchObject({ status: 404 });
    await expect(discipline.residentHistory(HEAD_A(), rb, {} as never)).rejects.toMatchObject({ status: 404 });
  });

  it("complaints: filed in the branch of the resident they are about; listed and handled per branch; the other branch's is 404; giving one to a team member is refused (422)", async () => {
    const ra = await resident(branchA, 'A1');
    const rb = await resident(branchB, 'B1');
    const ca = await complaints.create(HEAD_A(), { resident_id: ra, category: 'plumbing', description: 'Tap leaks' } as never);
    const cb = await complaints.create(HEAD_B(), { resident_id: rb, category: 'electrical', description: 'Fan broken' } as never);
    expect([ca.branch_id, cb.branch_id]).toEqual([branchA, branchB]);
    await expect(complaints.create(HEAD_A(), { resident_id: rb, category: 'other', description: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    expect((await complaints.findAll(HEAD_A(), {} as never)).data.map((c) => c.complaint_id)).toEqual([ca.complaint_id]);
    expect((await complaints.findAll(OWNER(), {} as never)).data).toHaveLength(2);
    await expect(complaints.findOne(HEAD_A(), cb.complaint_id)).rejects.toMatchObject({ status: 404 });
    await expect(complaints.update(HEAD_A(), cb.complaint_id, { description: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(complaints.addUpdate(HEAD_A(), cb.complaint_id, { notes: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(complaints.listUpdates(HEAD_A(), cb.complaint_id)).rejects.toMatchObject({ status: 404 });
    await expect(complaints.assign(HEAD_A(), ca.complaint_id, { assigned_to: 'someone' } as never)).rejects.toMatchObject({ response: expect.objectContaining({ error: 'ASSIGN_NOT_AVAILABLE' }) });
    expect((await complaints.changeStatus(HEAD_A(), ca.complaint_id, 'in_progress', undefined)).status).toBe('in_progress');
  });

  it('a closed branch is read-only (422) for all of it and can still be read; the module login is unchanged', async () => {
    const ra = await resident(branchA, 'A1');
    const pa = await passes.create(HEAD_A(), passDto(ra) as never);
    const ca = await complaints.create(HEAD_A(), { resident_id: ra, category: 'plumbing', description: 'Tap leaks' } as never);
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(passes.create(HEAD_A(), passDto(ra) as never)).rejects.toMatchObject({ status: 422 });
    await expect(passes.approve(HEAD_A(), pa.gate_pass_id, 'ok')).rejects.toMatchObject({ status: 422 });
    await expect(attendance.mark(HEAD_A(), { resident_id: ra, session: 'morning', status: 'present' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(visitors.create(HEAD_A(), { resident_id: ra, visitor_name: 'Dad', relation: 'father' } as never)).rejects.toMatchObject({ status: 422 });
    await expect(complaints.update(HEAD_A(), ca.complaint_id, { description: 'x' } as never)).rejects.toMatchObject({ status: 422 });
    expect((await passes.findOne(HEAD_A(), pa.gate_pass_id)).gate_pass_id).toBe(pa.gate_pass_id);
    // the module login: sees everything, what it creates has no branch
    expect((await passes.findAll(LEGACY, {} as never)).data).toHaveLength(1);
    const rl = await resident(null, 'L1');
    const cl = await complaints.create(LEGACY, { resident_id: rl, category: 'other', description: 'legacy' } as never);
    expect(cl.branch_id).toBeNull();
    expect((await complaints.findAll(HEAD_A(), {} as never)).data).toHaveLength(1); // a whole-institute complaint is not the branch's
  });
});
