import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { BiometricService } from './biometric/biometric.service';
import { AttActor, platformAttActor } from './common/att-actor';
import { AttendanceAccessService } from './common/attendance-access.service';
import { AttendanceEngineService } from './common/attendance-engine.service';
import { AttendanceNotificationService } from './common/attendance-notification.service';
import { AttendanceScopeService } from './common/attendance-scope.service';
import { AttendanceDashboardService } from './dashboard/dashboard.service';
import { AttendanceReportsService } from './reports/reports.service';
import { AttendanceRosterService } from './roster/roster.service';
import { AttendanceCalendarService } from './setup/calendar.service';
import { AttendanceSettingsService } from './setup/settings.service';
import { AttendanceStructureService } from './setup/structure.service';
import { ShiftsService } from './staff-attendance/shifts.service';
import { StaffAttendanceService } from './staff-attendance/staff-attendance.service';
import { QrScanService } from './student-attendance/qr-scan.service';
import { StudentAttendanceService } from './student-attendance/student-attendance.service';
import { CorrectionsService } from './workflow/corrections.service';
import { LeavesService } from './workflow/leaves.service';

jest.mock('puppeteer', () => ({}));

/**
 * Branch-wise Attendance against a REAL PostgreSQL. Each ERP branch has an attendance branch that mirrors it (made on first use);
 * classes, employees and devices belong to one; sections, students, registers, leave and corrections follow them. A Centre Head sees and
 * changes only their branch (another branch is 404, never "forbidden"), the Owner sees all, a closed branch is read-only, an edit never
 * moves a record to another branch, devices with no branch are the whole institute's, and the module login is unchanged. OFF unless
 * ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(120_000);

const INSTITUTE = 'inst-att-1';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const ME = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';
const OTHER = 'lms_coaching:5a1d2e3f-0b9c-4d8e-9f7a-6b5c4d3e2f10';

const TABLES = [
  'attendance_biometric_punches', 'attendance_sync_logs', 'attendance_biometric_devices', 'attendance_corrections', 'attendance_leaves',
  'attendance_staff_records', 'attendance_student_records', 'attendance_shift_assignments', 'attendance_shifts', 'attendance_students',
  'attendance_sections', 'attendance_classes', 'attendance_employees', 'attendance_subjects', 'attendance_notifications',
  'attendance_settings', 'attendance_working_days', 'attendance_holidays', 'attendance_branches',
];

suite('attendance, branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let scope: AttendanceScopeService;
  let structure: AttendanceStructureService;
  let roster: AttendanceRosterService;
  let students: StudentAttendanceService;
  let staff: StaffAttendanceService;
  let shifts: ShiftsService;
  let leaves: LeavesService;
  let corrections: CorrectionsService;
  let biometric: BiometricService;
  let dashboard: AttendanceDashboardService;
  let reports: AttendanceReportsService;
  let qr: QrScanService;
  let erpA = '';
  let erpB = '';
  const audit = { log: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    scope = new AttendanceScopeService(prisma as never, gate);
    const settings = new AttendanceSettingsService(prisma as never, audit as never);
    const calendar = new AttendanceCalendarService(prisma as never, audit as never);
    const access = new AttendanceAccessService(prisma as never);
    const notifications = new AttendanceNotificationService(prisma as never);
    const engine = new AttendanceEngineService(prisma as never, settings, access);
    structure = new AttendanceStructureService(prisma as never, audit as never, scope);
    roster = new AttendanceRosterService(prisma as never, audit as never, scope);
    students = new StudentAttendanceService(prisma as never, audit as never, notifications, engine, settings, calendar, scope);
    staff = new StaffAttendanceService(prisma as never, audit as never, notifications, engine, settings, calendar, scope);
    shifts = new ShiftsService(prisma as never, audit as never, scope);
    leaves = new LeavesService(prisma as never, audit as never, notifications, access, scope);
    corrections = new CorrectionsService(prisma as never, audit as never, notifications, engine, settings, scope);
    biometric = new BiometricService(prisma as never, engine, audit as never, settings, scope);
    dashboard = new AttendanceDashboardService(prisma as never, settings, staff, scope);
    reports = new AttendanceReportsService(prisma as never, {} as never, students, staff, settings, calendar, scope);
    qr = new QrScanService(prisma as never, engine, audit as never, scope);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of TABLES) await prisma.$executeRawUnsafe(`DELETE FROM ${t} WHERE ${t === 'attendance_biometric_punches' || t === 'attendance_sync_logs' || t === 'attendance_shift_assignments' ? 'TRUE' : `institute_id = '${INSTITUTE}'`}`).catch(() => undefined);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id = '${INSTITUTE}')`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id = '${INSTITUTE}'`);
  }

  let tenantId = '';
  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Att Test', source: 'PLATFORM', edition: 'SCHOOL' } as never });
    tenantId = tenant.id;
    erpA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    erpB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    audit.log.mockClear();
  });

  // ── who is calling ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const KEYS = [
    'erp.attendance.student_attendance.view', 'erp.attendance.student_attendance.mark', 'erp.attendance.student_attendance.approve',
    'erp.attendance.staff_attendance.view', 'erp.attendance.staff_attendance.mark', 'erp.attendance.staff_attendance.approve',
    'erp.attendance.student.view', 'erp.attendance.student.manage', 'erp.attendance.employee.view', 'erp.attendance.employee.manage',
    'erp.attendance.structure.view', 'erp.attendance.structure.manage', 'erp.attendance.shift.view', 'erp.attendance.shift.assign',
    'erp.attendance.leave.view', 'erp.attendance.leave.create', 'erp.attendance.leave.approve',
    'erp.attendance.correction.view', 'erp.attendance.correction.create', 'erp.attendance.correction.approve',
    'erp.attendance.biometric.view', 'erp.attendance.biometric.manage', 'erp.attendance.report.view', 'erp.attendance.dashboard.view',
    'erp.attendance.settings.view',
  ];
  const platformActor = (grants: Grant[], who = ME): AttActor => {
    const branches = new Map([[PA, { id: erpA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: erpB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: who, instituteId: INSTITUTE, tenantId, platformTenantId: 'pt', edition: 'SCHOOL', mods: ['erp.attendance'],
      grants, key: KEYS[0], effectiveScope: 'all', branch: null, branches,
    };
    return platformAttActor({ platformAccess: token });
  };
  const grant = (b: string[], scopeName: 'branch' | 'all'): Grant => ({ b, p: KEYS.map((k) => `${k}:${scopeName}`) } as unknown as Grant);
  const OWNER = (who?: string) => platformActor([grant(['*'], 'all')], who);
  const HEAD_A = (who?: string) => platformActor([grant([PA], 'branch')], who);
  const HEAD_B = (who?: string) => platformActor([grant([PB], 'branch')], who);
  const LEGACY = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true } as AttActor;

  /** the attendance branch that mirrors an ERP branch (made when the Head first lists branches) */
  async function mirror(actor: AttActor, erp: string): Promise<number> {
    await structure.listBranches(actor);
    return (await prisma.attendanceBranch.findFirstOrThrow({ where: { institute_id: INSTITUTE, erp_branch_id: erp } })).branch_id;
  }
  async function setup(actor: AttActor, erp: string, tag: string) {
    const branch_id = await mirror(actor, erp);
    const cls = await structure.createClass(actor, { branch_id, name: `Class ${tag}`, academic_year: '2026-27' } as never);
    const sec = await structure.createSection(actor, { class_id: cls.class_id, name: tag } as never);
    const stu = await roster.createStudent(actor, { section_id: sec.section_id, admission_no: `ADM-${tag}`, name: `Student ${tag}` } as never);
    const emp = await roster.createEmployee(actor, { branch_id, employee_code: `EMP-${tag}`, name: `Teacher ${tag}` } as never);
    return { branch_id, cls, sec, stu, emp };
  }
  const today = new Date().toISOString().slice(0, 10);

  // ── tests ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  it('branches: each ERP branch gets its attendance branch on first use; a Head lists only their own; the Owner lists every ERP branch plus module-login branches', async () => {
    const legacy = await prisma.attendanceBranch.create({ data: { institute_id: INSTITUTE, name: 'Made on module login', code: 'LEG' } });
    const a = await structure.listBranches(HEAD_A());
    expect(a.map((b) => b.erp_branch_id)).toEqual([erpA]);
    const b = await structure.listBranches(HEAD_B());
    expect(b.map((x) => x.erp_branch_id)).toEqual([erpB]);
    const owner = await structure.listBranches(OWNER());
    expect(owner.map((x) => x.name).sort()).toEqual(['Branch A', 'Branch B', 'Made on module login']);
    expect(owner.find((x) => x.branch_id === legacy.branch_id)!.erp_branch_id).toBeNull();
    // asking again does not make a second mirror
    await structure.listBranches(HEAD_A());
    expect(await prisma.attendanceBranch.count({ where: { institute_id: INSTITUTE, erp_branch_id: erpA } })).toBe(1);
    // a Head with the same code as an existing module-login branch still gets a mirror (the code gets a suffix)
    await prisma.attendanceBranch.deleteMany({ where: { institute_id: INSTITUTE, erp_branch_id: erpA } });
    await prisma.attendanceBranch.create({ data: { institute_id: INSTITUTE, name: 'Clash', code: 'A' } });
    expect((await structure.listBranches(HEAD_A())).map((x) => x.erp_branch_id)).toEqual([erpA]);
  });

  it('classes, sections and subjects: filed per branch; the other branch is 404 to open, change and delete; the Owner sees both', async () => {
    const a = await setup(HEAD_A(), erpA, 'A');
    const b = await setup(HEAD_B(), erpB, 'B');
    expect((await structure.listClasses(HEAD_A(), {})).map((c) => c.class_id)).toEqual([a.cls.class_id]);
    expect((await structure.listClasses(HEAD_B(), {})).map((c) => c.class_id)).toEqual([b.cls.class_id]);
    expect(await structure.listClasses(OWNER(), {})).toHaveLength(2);
    expect((await structure.listSections(HEAD_A())).map((s) => s.section_id)).toEqual([a.sec.section_id]);
    await expect(structure.updateClass(HEAD_A(), b.cls.class_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(structure.deleteClass(HEAD_A(), b.cls.class_id)).rejects.toMatchObject({ status: 404 });
    await expect(structure.createSection(HEAD_A(), { class_id: b.cls.class_id, name: 'Z' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(structure.updateSection(HEAD_A(), b.sec.section_id, { name: 'Z' } as never)).rejects.toMatchObject({ status: 404 });
    // naming the other branch for a new class is 404 as well (it is not theirs to see)
    await expect(structure.createClass(HEAD_A(), { branch_id: b.branch_id, name: 'Sneaky', academic_year: '2026-27' } as never)).rejects.toMatchObject({ status: 404 });
    // a class cannot be moved to another branch by an edit
    await expect(structure.updateClass(OWNER(), a.cls.class_id, { branch_id: b.branch_id } as never)).rejects.toMatchObject({ response: { error: 'BRANCH_CHANGE_NOT_ALLOWED' } });
    // subjects are institute-wide: every branch reads them (the listing has no branch filter)
    const sub = await structure.createSubject(OWNER(), { name: 'Maths', code: 'm1' } as never);
    expect((await structure.listSubjects(INSTITUTE)).map((s) => s.subject_id)).toEqual([sub.subject_id]);
  });

  it('students and employees: per branch; the other branch is 404; an edit cannot move one across branches; QR is per branch', async () => {
    const a = await setup(HEAD_A(), erpA, 'A');
    const b = await setup(HEAD_B(), erpB, 'B');
    const q = { page: '1', limit: '50' } as never;
    expect(((await roster.listStudents(HEAD_A(), q)).data as { student_id: number }[]).map((s) => s.student_id)).toEqual([a.stu.student_id]);
    expect(((await roster.listStudents(OWNER(), q)).data as unknown[])).toHaveLength(2);
    expect(((await roster.listEmployees(HEAD_B(), q)).data as { employee_id: number }[]).map((e) => e.employee_id)).toEqual([b.emp.employee_id]);
    await expect(roster.getStudent(HEAD_A(), b.stu.student_id)).rejects.toMatchObject({ status: 404 });
    await expect(roster.updateStudent(HEAD_A(), b.stu.student_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(roster.deleteStudent(HEAD_A(), b.stu.student_id)).rejects.toMatchObject({ status: 404 });
    await expect(roster.studentQr(HEAD_A(), b.stu.student_id)).rejects.toMatchObject({ status: 404 });
    await expect(roster.rotateStudentQr(HEAD_A(), b.stu.student_id)).rejects.toMatchObject({ status: 404 });
    await expect(roster.getEmployee(HEAD_A(), b.emp.employee_id)).rejects.toMatchObject({ status: 404 });
    await expect(roster.updateEmployee(HEAD_A(), b.emp.employee_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(roster.createStudent(HEAD_A(), { section_id: b.sec.section_id, admission_no: 'X', name: 'X' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(roster.createEmployee(HEAD_A(), { branch_id: b.branch_id, employee_code: 'X', name: 'X' } as never)).rejects.toMatchObject({ status: 404 });
    // the Owner can see both, but cannot move a student into the other branch's section, nor an employee to the other branch
    await expect(roster.updateStudent(OWNER(), a.stu.student_id, { section_id: b.sec.section_id } as never)).rejects.toMatchObject({ response: { error: 'BRANCH_CHANGE_NOT_ALLOWED' } });
    await expect(roster.updateEmployee(OWNER(), a.emp.employee_id, { branch_id: b.branch_id } as never)).rejects.toMatchObject({ response: { error: 'BRANCH_CHANGE_NOT_ALLOWED' } });
    // bulk import: only sections of the caller's branch are accepted
    const bulk = await roster.bulkCreateStudents(HEAD_A(), { students: [{ section_id: a.sec.section_id, admission_no: 'A2', name: 'A2' }, { section_id: b.sec.section_id, admission_no: 'B2', name: 'B2' }] } as never);
    expect(bulk).toMatchObject({ created_count: 1, skipped_count: 1 });
    expect(await prisma.attendanceStudent.count({ where: { institute_id: INSTITUTE, admission_no: 'B2' } })).toBe(0);
  });

  it('student attendance: mark, sheet, punch, QR scan, pending, decide, daily, monthly and history are per branch', async () => {
    const a = await setup(HEAD_A(), erpA, 'A');
    const b = await setup(HEAD_B(), erpB, 'B');
    await students.mark(HEAD_A(), { section_id: a.sec.section_id, date: today, entries: [{ student_id: a.stu.student_id, status: 'present' }] } as never);
    await students.mark(HEAD_B(), { section_id: b.sec.section_id, date: today, entries: [{ student_id: b.stu.student_id, status: 'absent' }] } as never);
    await expect(students.mark(HEAD_A(), { section_id: b.sec.section_id, date: today, entries: [{ student_id: b.stu.student_id, status: 'present' }] } as never)).rejects.toMatchObject({ status: 404 });
    await expect(students.sheet(HEAD_A(), b.sec.section_id, today)).rejects.toMatchObject({ status: 404 });
    await expect(students.punch(HEAD_A(), { student_id: b.stu.student_id } as never)).rejects.toMatchObject({ status: 404 });
    await expect(students.history(HEAD_A(), b.stu.student_id, today, today)).rejects.toMatchObject({ status: 404 });
    const tokenB = (await prisma.attendanceStudent.findUniqueOrThrow({ where: { student_id: b.stu.student_id } })).qr_token;
    await expect(qr.scan(HEAD_A(), tokenB)).rejects.toMatchObject({ status: 404 });
    expect(((await students.daily(HEAD_A(), today, {})).sections).map((s) => s.section_id)).toEqual([a.sec.section_id]);
    expect(((await students.daily(OWNER(), today, {})).sections)).toHaveLength(2);
    expect((await students.monthly(HEAD_B(), new Date().getFullYear(), new Date().getMonth() + 1, {})).students.map((s) => s.student_id)).toEqual([b.stu.student_id]);
    // approvals: a pending mark of the other branch cannot be seen or decided
    await prisma.attendanceStudentRecord.updateMany({ where: { institute_id: INSTITUTE }, data: { approval_status: 'pending' } });
    expect(((await students.pending(HEAD_A(), {} as never)).data as { section_id: number }[]).map((r) => r.section_id)).toEqual([a.sec.section_id]);
    const recB = await prisma.attendanceStudentRecord.findFirstOrThrow({ where: { institute_id: INSTITUTE, section_id: b.sec.section_id } });
    await expect(students.decide(HEAD_A(), { record_ids: [recB.record_id], action: 'approve' } as never)).rejects.toMatchObject({ response: { error: 'NOTHING_TO_DECIDE' } });
    expect((await prisma.attendanceStudentRecord.findUniqueOrThrow({ where: { record_id: recB.record_id } })).approval_status).toBe('pending');
    const ok = await students.decide(HEAD_B(), { record_ids: [recB.record_id], action: 'approve' } as never);
    expect(ok.updated).toBe(1);
  });

  it('staff attendance and shifts: per branch; a shift cannot be assigned to an employee of another branch; shift definitions are shared', async () => {
    const a = await setup(HEAD_A(), erpA, 'A');
    const b = await setup(HEAD_B(), erpB, 'B');
    await staff.mark(HEAD_A(), { date: today, entries: [{ employee_id: a.emp.employee_id, status: 'present' }] } as never);
    await expect(staff.mark(HEAD_A(), { date: today, entries: [{ employee_id: b.emp.employee_id, status: 'present' }] } as never)).rejects.toMatchObject({ status: 404 });
    await expect(staff.punch(HEAD_A(), { employee_id: b.emp.employee_id } as never)).rejects.toMatchObject({ status: 404 });
    await expect(staff.history(HEAD_A(), b.emp.employee_id, today, today)).rejects.toMatchObject({ status: 404 });
    expect((await staff.sheet(HEAD_A(), today, {})).employees.map((e) => e.employee_id)).toEqual([a.emp.employee_id]);
    expect((await staff.monthlySummary(HEAD_B(), new Date().getFullYear(), new Date().getMonth() + 1, {})).employees.map((e) => e.employee_id)).toEqual([b.emp.employee_id]);
    expect((await staff.daily(HEAD_A(), today, {})).total_employees).toBe(1);
    expect((await staff.daily(OWNER(), today, {})).total_employees).toBe(2);
    const shift = await shifts.create(OWNER(), { name: 'Day', start_time: '09:00', end_time: '17:00' } as never);
    await expect(shifts.assign(HEAD_A(), { employee_ids: [b.emp.employee_id], shift_id: shift.shift_id, effective_from: today } as never)).rejects.toMatchObject({ status: 404 });
    await shifts.assign(HEAD_A(), { employee_ids: [a.emp.employee_id], shift_id: shift.shift_id, effective_from: today } as never);
    await shifts.assign(HEAD_B(), { employee_ids: [b.emp.employee_id], shift_id: shift.shift_id, effective_from: today } as never);
    expect((await shifts.listAssignments(HEAD_A())).map((x) => x.employee_id)).toEqual([a.emp.employee_id]);
    expect(await shifts.listAssignments(OWNER())).toHaveLength(2);
    expect((await shifts.list(INSTITUTE)).map((s) => s.shift_id)).toEqual([shift.shift_id]);
  });

  it('leave and corrections: per branch; maker-checker still holds; the other branch is 404 to approve or cancel', async () => {
    const a = await setup(HEAD_A(), erpA, 'A');
    const b = await setup(HEAD_B(), erpB, 'B');
    const la = await leaves.create(HEAD_A(), { person_type: 'student', student_id: a.stu.student_id, from_date: today, to_date: today } as never);
    const lb = await leaves.create(HEAD_B(), { person_type: 'employee', employee_id: b.emp.employee_id, from_date: today, to_date: today } as never);
    await expect(leaves.create(HEAD_A(), { person_type: 'student', student_id: b.stu.student_id, from_date: today, to_date: today } as never)).rejects.toMatchObject({ status: 404 });
    expect(((await leaves.list(HEAD_A(), {} as never)).data as { leave_id: number }[]).map((l) => l.leave_id)).toEqual([la.leave_id]);
    expect(((await leaves.list(OWNER(), {} as never)).data as unknown[])).toHaveLength(2);
    await expect(leaves.decide(HEAD_A(), lb.leave_id, { action: 'approve' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(leaves.cancel(HEAD_A(), lb.leave_id)).rejects.toMatchObject({ status: 404 });
    expect((await leaves.decide(HEAD_A(), la.leave_id, { action: 'approve' } as never)).status).toBe('approved');

    const ca = await corrections.create(HEAD_A('lms_coaching:maker'), { person_type: 'student', student_id: a.stu.student_id, date: today, requested_status: 'present', reason: 'forgot' } as never);
    const cb = await corrections.create(HEAD_B(), { person_type: 'employee', employee_id: b.emp.employee_id, date: today, requested_status: 'present', reason: 'forgot' } as never);
    expect(((await corrections.list(HEAD_A(), {} as never)).data as { correction_id: number }[]).map((c) => c.correction_id)).toEqual([ca.correction_id]);
    await expect(corrections.decide(HEAD_A(), cb.correction_id, { action: 'approve' } as never)).rejects.toMatchObject({ status: 404 });
    // maker-checker: you cannot approve what you asked for yourself (a platform person has no institute-admin exemption)
    await expect(corrections.decide(HEAD_A('lms_coaching:maker'), ca.correction_id, { action: 'approve' } as never)).rejects.toMatchObject({ status: 403 });
    expect((await corrections.decide(HEAD_A(OTHER), ca.correction_id, { action: 'approve' } as never)).status).toBe('approved');
  });

  it('biometric devices: per branch; a device with no branch is the whole institute\'s (invisible to a Head); a Head must name their branch', async () => {
    const branchA = await mirror(HEAD_A(), erpA);
    const branchB = await mirror(HEAD_B(), erpB);
    const da = await biometric.createDevice(HEAD_A(), { name: 'Gate A', serial_number: 'SN-A', branch_id: branchA } as never);
    const db = await biometric.createDevice(HEAD_B(), { name: 'Gate B', serial_number: 'SN-B', branch_id: branchB } as never);
    const whole = await biometric.createDevice(OWNER(), { name: 'Server room', serial_number: 'SN-W' } as never);
    await expect(biometric.createDevice(HEAD_A(), { name: 'x', serial_number: 'SN-X' } as never)).rejects.toMatchObject({ response: { error: 'BRANCH_REQUIRED' } });
    await expect(biometric.createDevice(HEAD_A(), { name: 'x', serial_number: 'SN-Y', branch_id: branchB } as never)).rejects.toMatchObject({ status: 404 });
    expect((await biometric.listDevices(HEAD_A())).map((d) => d.device_id)).toEqual([da.device_id]);
    expect((await biometric.listDevices(OWNER())).map((d) => d.device_id).sort()).toEqual([da.device_id, db.device_id, whole.device_id].sort());
    expect((await biometric.syncStatus(HEAD_B())).totals.devices).toBe(1);
    await expect(biometric.updateDevice(HEAD_A(), db.device_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(biometric.rotateKey(HEAD_A(), db.device_id)).rejects.toMatchObject({ status: 404 });
    await expect(biometric.removeDevice(HEAD_A(), whole.device_id)).rejects.toMatchObject({ status: 404 });
    await expect(biometric.updateDevice(OWNER(), da.device_id, { branch_id: branchB } as never)).rejects.toMatchObject({ response: { error: 'BRANCH_CHANGE_NOT_ALLOWED' } });
    expect((await biometric.listPunches(HEAD_A(), {} as never)).data).toEqual([]);
    expect((await biometric.listSyncLogs(HEAD_A(), {} as never)).data).toEqual([]);
  });

  it('dashboard and reports count only the caller\'s branches', async () => {
    const a = await setup(HEAD_A(), erpA, 'A');
    await setup(HEAD_B(), erpB, 'B');
    await students.mark(HEAD_A(), { section_id: a.sec.section_id, date: today, entries: [{ student_id: a.stu.student_id, status: 'present' }] } as never);
    const da = await dashboard.summary(HEAD_A());
    expect(da.students.total).toBe(1);
    expect(da.students.present).toBe(1);
    expect(da.staff.total_employees).toBe(1);
    expect((await dashboard.summary(OWNER())).students.total).toBe(2);
    const wise = await reports.build(HEAD_A(), 'branch-wise', {} as never);
    expect(wise.rows.map((r) => r.branch)).toEqual(['Branch A']);
    expect((await reports.build(OWNER(), 'branch-wise', {} as never)).rows).toHaveLength(2);
    const sw = await reports.build(HEAD_A(), 'student-wise', {} as never);
    expect(sw.rows).toHaveLength(1);
    const dev = await reports.build(HEAD_B(), 'biometric-device', {} as never);
    expect(dev.rows).toHaveLength(0);
  });

  it('a closed branch is read-only: everything is still readable, every write is 422 BRANCH_CLOSED', async () => {
    const a = await setup(HEAD_A(), erpA, 'A');
    await prisma.erpBranch.update({ where: { id: erpA }, data: { status: 'CLOSED', closed_at: new Date() } });
    expect((await structure.listClasses(HEAD_A(), {})).map((c) => c.class_id)).toEqual([a.cls.class_id]);
    expect(((await roster.listStudents(HEAD_A(), { page: '1', limit: '10' } as never)).data as unknown[])).toHaveLength(1);
    const closed = { response: { error: 'BRANCH_CLOSED' } };
    await expect(structure.createClass(HEAD_A(), { branch_id: a.branch_id, name: 'New', academic_year: '2026-27' } as never)).rejects.toMatchObject(closed);
    await expect(structure.updateClass(HEAD_A(), a.cls.class_id, { name: 'x' } as never)).rejects.toMatchObject(closed);
    await expect(roster.updateStudent(HEAD_A(), a.stu.student_id, { name: 'x' } as never)).rejects.toMatchObject(closed);
    await expect(roster.createEmployee(HEAD_A(), { branch_id: a.branch_id, employee_code: 'N', name: 'N' } as never)).rejects.toMatchObject(closed);
    await expect(students.mark(HEAD_A(), { section_id: a.sec.section_id, date: today, entries: [{ student_id: a.stu.student_id, status: 'present' }] } as never)).rejects.toMatchObject(closed);
    await expect(staff.mark(HEAD_A(), { date: today, entries: [{ employee_id: a.emp.employee_id, status: 'present' }] } as never)).rejects.toMatchObject(closed);
    await expect(leaves.create(HEAD_A(), { person_type: 'student', student_id: a.stu.student_id, from_date: today, to_date: today } as never)).rejects.toMatchObject(closed);
    await expect(biometric.createDevice(HEAD_A(), { name: 'g', serial_number: 'SN-CL', branch_id: a.branch_id } as never)).rejects.toMatchObject(closed);
  });

  it('the module login is unchanged: the whole institute, no mirrors made, a branch is named as before, and it can still make a branch', async () => {
    const branch = await structure.createBranch(LEGACY, { name: 'Main Campus', code: 'main' } as never);
    expect(branch.erp_branch_id).toBeNull();
    const cls = await structure.createClass(LEGACY, { branch_id: branch.branch_id, name: 'C1', academic_year: '2026-27' } as never);
    const sec = await structure.createSection(LEGACY, { class_id: cls.class_id, name: 'S1' } as never);
    const stu = await roster.createStudent(LEGACY, { section_id: sec.section_id, admission_no: 'L1', name: 'Legacy' } as never);
    await students.mark(LEGACY, { section_id: sec.section_id, date: today, entries: [{ student_id: stu.student_id, status: 'present' }] } as never);
    // listing and reading as the module login makes no mirror for the ERP branches
    await structure.listBranches(LEGACY);
    expect(await structure.listClasses(LEGACY, {})).toHaveLength(1);
    expect(await prisma.attendanceBranch.count({ where: { institute_id: INSTITUTE, erp_branch_id: { not: null } } })).toBe(0);
    // a platform Head of branch A does not see a module-login branch's class at all
    expect(await structure.listClasses(HEAD_A(), {})).toHaveLength(0);
    // and the Owner (whole institute) does reach the module-login class
    expect(await structure.listClasses(OWNER(), {})).toHaveLength(1);
  });
});
