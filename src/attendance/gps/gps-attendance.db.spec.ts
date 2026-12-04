import { PrismaClient } from '@prisma/client';
import { describeDatabase } from '../../tenancy/cli-safety';
import { AttendanceEngineService } from '../common/attendance-engine.service';
import { AttendanceScopeService } from '../common/attendance-scope.service';
import { AttendanceSettingsService } from '../setup/settings.service';
import { GpsAttendanceService, indiaDay, isInside } from './gps-attendance.service';

describe('GPS rules', () => {
  it('inside only when near and sure enough; the day is India’s', () => {
    expect(isInside(50, 20, 100)).toBe(true);
    expect(isInside(101, 20, 100)).toBe(false);
    expect(isInside(10, 5000, 100)).toBe(false);
    expect(indiaDay(new Date('2026-12-03T20:00:00Z'))).toBe('2026-12-04');
  });
});

/** Against a REAL PostgreSQL. OFF unless ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL *_test database. */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const I = 'inst-gps';
const OTHER = 'inst-gps-other';
const PT = 'c1111111-1111-4111-8111-111111111111';
const PB = 'c2222222-2222-4222-8222-222222222222';
const STUDENT = 'lms_coaching:c3333333-3333-4333-8333-333333333333';
const TEACHER = 'lms_coaching:c4444444-4444-4444-8444-444444444444';
const HERE = { latitude: 23.3441, longitude: 85.3096, accuracy: 15 };
const FAR = { latitude: 23.36, longitude: 85.3096, accuracy: 15 };
const NOW = new Date(Date.now() - 60_000);

suite('GPS attendance in the ERP (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let svc: GpsAttendanceService;
  const made: Record<string, number> = {};
  let erpTenant = '';

  const clean = async () => {
    const where = { institute_id: { in: [I, OTHER] } };
    await prisma.attendanceGpsCheckin.deleteMany({ where });
    await prisma.attendanceGpsSite.deleteMany({ where });
    await prisma.attendanceStaffRecord.deleteMany({ where });
    await prisma.attendanceStudentRecord.deleteMany({ where });
    await prisma.attendanceStudent.deleteMany({ where });
    await prisma.attendanceSection.deleteMany({ where });
    await prisma.attendanceClass.deleteMany({ where });
    await prisma.attendanceEmployee.deleteMany({ where });
    await prisma.attendanceBranch.deleteMany({ where });
    await prisma.attendanceSetting.deleteMany({ where });
    await prisma.erpBranch.deleteMany({ where: { tenant: { institute_id: I } } });
    await prisma.erpTenant.deleteMany({ where: { institute_id: I } });
  };

  const admin = (inst = I, ref = 'admin') => ({ institute_id: inst, eddva_user_id: ref }) as never;

  beforeAll(async () => {
    describeDatabase(url!);
    const u = new URL(url!);
    if (!['127.0.0.1', 'localhost', '::1'].includes(u.hostname) || !u.pathname.endsWith('_test')) throw new Error('ERP_TEST_DATABASE_URL must be a LOCAL *_test database');
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: I, platform_tenant_id: PT, slug: 'gps', name: 'GPS', edition: 'COACHING' as never, status: 'ACTIVE' as never, source: 'PLATFORM' as never } });
    erpTenant = tenant.id;
    const erpBranch = await prisma.erpBranch.create({ data: { tenant_id: erpTenant, platform_branch_id: PB, name: 'Lalpur', code: 'L' } });
    const branch = await prisma.attendanceBranch.create({ data: { institute_id: I, name: 'Lalpur', code: 'L', erp_branch_id: erpBranch.id } });
    made.branch = branch.branch_id;
    const foreign = await prisma.attendanceBranch.create({ data: { institute_id: OTHER, name: 'Theirs', code: 'T' } });
    made.foreign = foreign.branch_id;
    const klass = await prisma.attendanceClass.create({ data: { institute_id: I, branch_id: branch.branch_id, name: '11', academic_year: '2027-28' } });
    const section = await prisma.attendanceSection.create({ data: { institute_id: I, class_id: klass.class_id, name: 'A' } });
    made.student = (await prisma.attendanceStudent.create({ data: { institute_id: I, section_id: section.section_id, name: 'Ravi', admission_no: 'A1', student_ref: STUDENT, qr_token: 'gps-qr-1' } })).student_id;
    made.employee = (await prisma.attendanceEmployee.create({ data: { institute_id: I, branch_id: branch.branch_id, employee_code: 'E1', name: 'Asha', staff_ref: TEACHER } })).employee_id;
    const settings = new AttendanceSettingsService(prisma as never, { log: jest.fn() } as never);
    svc = new GpsAttendanceService(prisma as never, new AttendanceEngineService(prisma as never, settings, {} as never), new AttendanceScopeService(prisma as never, {} as never));
  });
  afterAll(async () => {
    if (prisma) {
      await clean();
      await prisma.$disconnect();
    }
  });

  const student = (o: Partial<{ userRef: string; platformBranchIds: string[] }> = {}) =>
    svc.lmsStudent({ platformTenantId: PT, userRef: STUDENT, name: 'Ravi', platformBranchIds: [PB], ...o });
  const records = () => prisma.attendanceStudentRecord.findMany({ where: { institute_id: I } });

  it('another institute’s branch cannot be given a location', async () => {
    await expect(svc.setSite(admin(), made.foreign, { latitude: 1, longitude: 1, radiusM: 100 })).rejects.toThrow('not found');
    await expect(svc.setSite(admin(), made.branch, { latitude: HERE.latitude, longitude: HERE.longitude, radiusM: 100 })).resolves.toMatchObject({ radiusM: 100 });
  });

  it('an unknown institute, or a student with no branch here, cannot check in', async () => {
    await expect(svc.lmsStudent({ platformTenantId: 'c9999999-9999-4999-8999-999999999999', userRef: STUDENT, name: 'x', platformBranchIds: [] })).rejects.toThrow('not set up in the ERP');
    const stranger = await student({ userRef: 'lms_coaching:c5555555-5555-4555-8555-555555555555', platformBranchIds: [] });
    await expect(svc.checkIn(stranger, HERE, NOW)).rejects.toThrow('not set up for your branch');
  });

  it('a student inside is accepted and written into attendance as GPS, once', async () => {
    const person = await student();
    expect(person).toMatchObject({ studentId: made.student, branchIds: [made.branch] });
    await expect(svc.checkIn(person, HERE, NOW)).resolves.toMatchObject({ record: { status: 'accepted' } });
    await expect(svc.checkIn(person, FAR, NOW)).resolves.toMatchObject({ alreadyCheckedIn: true });
    const rows = await records();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'gps', student_id: made.student });
  });

  it('someone not in the roster is still recorded, with nothing written to attendance', async () => {
    const person = await student({ userRef: 'lms_coaching:c6666666-6666-4666-8666-666666666666' });
    await expect(svc.checkIn(person, HERE, NOW)).resolves.toMatchObject({ record: { status: 'accepted' } });
    await expect(records()).resolves.toHaveLength(1);
    const listed = await svc.records(admin(), { day: indiaDay(NOW) });
    expect(listed.map((r) => r.inRoster).sort()).toEqual([false, true]);
  });

  it('an employee away from the branch waits for review, and is written only when approved by someone else', async () => {
    const person = await svc.employee({ institute_id: I, eddva_user_id: TEACHER } as never);
    const { record } = await svc.checkIn(person, FAR, NOW);
    expect(record.status).toBe('review');
    await expect(prisma.attendanceStaffRecord.count({ where: { institute_id: I } })).resolves.toBe(0);
    await expect(svc.decide(admin(I, TEACHER), record.id, 'approved')).rejects.toThrow('your own');
    await expect(svc.decide(admin(OTHER), record.id, 'approved')).rejects.toThrow('not found');
    await expect(svc.decide(admin(), record.id, 'approved')).resolves.toMatchObject({ status: 'approved' });
    const rows = await prisma.attendanceStaffRecord.findMany({ where: { institute_id: I } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'gps', employee_id: made.employee });
    await expect(svc.decide(admin(), record.id, 'rejected')).rejects.toThrow('not waiting');
  });

  it('a sign-in that matches no employee is told', async () => {
    await expect(svc.employee({ institute_id: I, eddva_user_id: 'lms_coaching:nobody' } as never)).rejects.toThrow('not matched');
    await expect(svc.records(admin(OTHER), { day: indiaDay(NOW) })).resolves.toEqual([]);
  });
});
