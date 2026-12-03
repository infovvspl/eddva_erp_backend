import { PrismaClient } from '@prisma/client';
import { describeDatabase } from '../../tenancy/cli-safety';
import { LeaveAttendanceLinkService, linkNote } from './leave-attendance-link.service';

/**
 * Staff/HR leave copied into Attendance, against a REAL PostgreSQL. OFF unless ERP_TEST_DATABASE_URL is set; refuses anything but
 * a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const MINE = 'inst-leave-link';
const THEIRS = 'inst-leave-link-other';
const DAY = (d: string) => new Date(`${d}T00:00:00.000Z`);

suite('employee leave link (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let svc: LeaveAttendanceLinkService;
  const ids: Record<string, number> = {};
  const staff = { staff_id: 7001, staff_code: 'TCH-7' };
  const leave = (o: Record<string, unknown> = {}) => ({ application_id: 501, from_date: DAY('2027-02-01'), to_date: DAY('2027-02-03'), is_half_day: false, reason: 'Family', staff, ...o });

  const clean = async () => {
    const where = { institute_id: { in: [MINE, THEIRS] } };
    await prisma.attendanceLeave.deleteMany({ where });
    await prisma.attendanceStaffRecord.deleteMany({ where });
    await prisma.attendanceEmployee.deleteMany({ where });
    await prisma.attendanceBranch.deleteMany({ where });
  };
  const employee = async (inst: string, ref: string | null, code: string) => {
    const branch = await prisma.attendanceBranch.upsert({
      where: { branch_id: ids[inst] ?? 0 }, update: {}, create: { institute_id: inst, name: 'Main', code: 'M' },
    });
    ids[inst] = branch.branch_id;
    const e = await prisma.attendanceEmployee.create({ data: { institute_id: inst, branch_id: branch.branch_id, employee_code: code, name: code, staff_ref: ref } });
    return e.employee_id;
  };
  const mark = (employee_id: number, inst: string, date: string, status: 'absent' | 'present') =>
    prisma.attendanceStaffRecord.create({ data: { institute_id: inst, employee_id, attendance_date: DAY(date), status, source: 'system', approval_status: 'approved' } });
  const statusOf = async (employee_id: number, date: string) =>
    (await prisma.attendanceStaffRecord.findFirst({ where: { employee_id, attendance_date: DAY(date) } }))?.status;

  beforeAll(async () => {
    describeDatabase(url!);
    const u = new URL(url!);
    if (!['127.0.0.1', 'localhost', '::1'].includes(u.hostname) || !u.pathname.endsWith('_test')) throw new Error('ERP_TEST_DATABASE_URL must be a LOCAL *_test database');
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await clean();
    ids.me = await employee(MINE, 'TCH-7', 'E1');
    ids.other = await employee(MINE, null, 'E2');
    ids.foreign = await employee(THEIRS, 'TCH-7', 'E3');
    await mark(ids.me, MINE, '2027-02-01', 'absent');
    await mark(ids.me, MINE, '2027-02-02', 'present');
    await mark(ids.other, MINE, '2027-02-01', 'absent');
    await mark(ids.foreign, THEIRS, '2027-02-01', 'absent');
    svc = new LeaveAttendanceLinkService(prisma as never);
  });
  afterAll(async () => {
    delete process.env.ERP_LEAVE_LINK;
    if (prisma) {
      await clean();
      await prisma.$disconnect();
    }
  });

  it('switch off: nothing is written', async () => {
    delete process.env.ERP_LEAVE_LINK;
    await expect(svc.approved(MINE, leave(), 'boss')).resolves.toEqual({ employees: 0 });
    await expect(prisma.attendanceLeave.count({ where: { institute_id: MINE } })).resolves.toBe(0);
  });

  it('copies to the matched employee of this institute only, once, and turns absent days into leave', async () => {
    process.env.ERP_LEAVE_LINK = 'true';
    await expect(svc.approved(MINE, leave(), 'boss')).resolves.toEqual({ employees: 1 });
    await svc.approved(MINE, leave(), 'boss');
    const rows = await prisma.attendanceLeave.findMany({ where: { institute_id: { in: [MINE, THEIRS] } } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ employee_id: ids.me, status: 'approved', decision_note: linkNote(501) });
    await expect(statusOf(ids.me, '2027-02-01')).resolves.toBe('leave');
    await expect(statusOf(ids.me, '2027-02-02')).resolves.toBe('present'); // someone who came in stays present
    await expect(statusOf(ids.other, '2027-02-01')).resolves.toBe('absent');
    await expect(statusOf(ids.foreign, '2027-02-01')).resolves.toBe('absent');
  });

  it('cancelling takes it back', async () => {
    await svc.cancelled(MINE, 501, 'boss');
    await expect(statusOf(ids.me, '2027-02-01')).resolves.toBe('absent');
    await expect(prisma.attendanceLeave.count({ where: { institute_id: MINE, status: 'approved' } })).resolves.toBe(0);
  });

  it('a half day makes no leave record, only turns an absent mark into a half day', async () => {
    await svc.approved(MINE, leave({ application_id: 502, from_date: DAY('2027-02-01'), to_date: DAY('2027-02-01'), is_half_day: true }), 'boss');
    await expect(statusOf(ids.me, '2027-02-01')).resolves.toBe('half_day');
    await expect(prisma.attendanceLeave.count({ where: { decision_note: linkNote(502) } })).resolves.toBe(0);
  });
});
