import { PrismaClient } from '@prisma/client';
import { CallLogsService } from '../../front-office/calls/call-logs';
import { describeDatabase } from '../../tenancy/cli-safety';
import { DailyWorkService, indiaDay } from './daily-work';

/**
 * Daily reports, tasks and the call log against a REAL PostgreSQL. OFF unless ERP_TEST_DATABASE_URL is set; refuses anything but a
 * LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const I = 'inst-work';
const OTHER = 'inst-work-other';

suite('daily reports, tasks and call log (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let work: DailyWorkService;
  const ids: Record<string, number> = {};
  const actor = (key: string, inst = I) => ({ institute_id: inst, eddva_user_id: `lms_coaching:${key}` }) as never;

  const clean = async () => {
    const where = { institute_id: { in: [I, OTHER] } };
    await prisma.frontOfficeCallLog.deleteMany({ where });
    await prisma.staffTask.deleteMany({ where });
    await prisma.staffDailyReport.deleteMany({ where });
    await prisma.staffMember.updateMany({ where, data: { reporting_to_id: null } });
    await prisma.staffMember.deleteMany({ where });
  };
  const person = async (key: string, inst: string, seniorId: number | null) =>
    (ids[key] = (
      await prisma.staffMember.create({
        data: { institute_id: inst, staff_code: key, staff_type: 'teaching', full_name: key, designation: 'x', date_of_joining: new Date('2026-01-01'), lms_user_id: key, reporting_to_id: seniorId },
      })
    ).staff_id);

  beforeAll(async () => {
    describeDatabase(url!);
    const u = new URL(url!);
    if (!['127.0.0.1', 'localhost', '::1'].includes(u.hostname) || !u.pathname.endsWith('_test')) throw new Error('ERP_TEST_DATABASE_URL must be a LOCAL *_test database');
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await clean();
    await person('head', I, null);
    await person('teacher', I, ids.head);
    await person('peer', I, null);
    await person('outsider', OTHER, null);
    work = new DailyWorkService(prisma as never);
  });
  afterAll(async () => {
    if (prisma) {
      await clean();
      await prisma.$disconnect();
    }
  });

  it('a report: one a day, for today or yesterday, locked once reviewed', async () => {
    await work.submit(actor('teacher'), { summary: 'Took two classes' });
    await work.submit(actor('teacher'), { summary: 'Took three classes' });
    const mine = await work.myReports(actor('teacher'));
    expect(mine).toHaveLength(1);
    expect(mine[0].summary).toBe('Took three classes');
    await expect(work.submit(actor('teacher'), { summary: 'x', report_date: '2020-01-01' })).rejects.toThrow('today or yesterday');

    const day = await work.teamDay(actor('head'), undefined);
    expect(day.team.map((t) => [t.full_name, !!t.report])).toEqual([['teacher', true]]);
    await expect(work.review(actor('peer'), mine[0].report_id, {})).rejects.toThrow('not found');
    await expect(work.review(actor('head'), mine[0].report_id, { comment: 'Good' })).resolves.toMatchObject({ review_comment: 'Good', reviewed_by: ids.head });
    await expect(work.submit(actor('teacher'), { summary: 'changed' })).rejects.toThrow('reviewed');
  });

  it('tasks go only down the direct line, and each side does only its part', async () => {
    await expect(work.assign(actor('peer'), { staff_id: ids.teacher, title: 'x' })).rejects.toThrow('report to you');
    await expect(work.assign(actor('teacher'), { staff_id: ids.head, title: 'x' })).rejects.toThrow('report to you');
    const task = await work.assign(actor('head'), { staff_id: ids.teacher, title: 'Prepare paper', due_date: '2027-01-05' });
    await expect(work.tasks(actor('teacher'), 'mine')).resolves.toMatchObject([{ title: 'Prepare paper', assigned_by_name: 'head' }]);
    await expect(work.setTaskStatus(actor('head'), task.task_id, { status: 'done' })).rejects.toThrow('doing the task');
    await expect(work.setTaskStatus(actor('teacher'), task.task_id, { status: 'cancelled' })).rejects.toThrow('gave the task');
    await expect(work.setTaskStatus(actor('peer'), task.task_id, { status: 'done' })).rejects.toThrow('not found');
    await expect(work.setTaskStatus(actor('teacher'), task.task_id, { status: 'done' })).resolves.toMatchObject({ status: 'done' });
  });

  it('no other institute, and a sign-in with no staff record is told', async () => {
    await expect(work.self(actor('teacher', OTHER))).rejects.toThrow('not matched');
    await expect(work.allReports(actor('outsider', OTHER), indiaDay(new Date()))).resolves.toEqual([]);
  });

  it('the call log: counted per person, kept inside the institute, no future calls', async () => {
    const calls = new CallLogsService(prisma as never, { log: jest.fn() } as never, { assertWritable: jest.fn() } as never);
    const base = { direction: 'outgoing' as const, contact_name: 'Parent', contact_phone: '+919876543210' };
    const first = await calls.create(I, { ...base, status: 'attempted' }, actor('teacher'));
    expect(first.logged_by_name).toBe('teacher');
    await calls.create(I, { ...base, status: 'connected' }, actor('teacher'));
    await expect(calls.create(I, { ...base, status: 'missed', call_at: '2099-01-01T00:00:00Z' }, actor('teacher'))).rejects.toThrow('future');
    await expect(calls.summary(I, {}, actor('head'))).resolves.toMatchObject([{ name: 'teacher', total: 2, outgoing: 2, attempted: 1, connected: 1 }]);
    await expect(calls.list(OTHER, {}, actor('outsider', OTHER))).resolves.toEqual([]);
    await expect(calls.update(OTHER, first.call_id, { status: 'connected' }, actor('outsider', OTHER))).rejects.toThrow('not found');
    await expect(calls.update(I, first.call_id, { status: 'follow_up_needed', follow_up_on: '2027-01-02' }, actor('teacher'))).resolves.toMatchObject({ status: 'follow_up_needed', contact_phone: '+919876543210' });
  });
});
