import { PrismaClient } from '@prisma/client';
import { EMAIL_NOTE, assertUnderDailyLimit } from '../../common/mail/staff-email';
import { ErpMailService } from '../../common/mail/erp-mail.service';
import { AbsenceEmailService } from './absence-email.service';

describe('email settings', () => {
  it('sends only with a key and sender; development mode only logs', () => {
    const mail = new ErpMailService();
    expect(mail.mode({} as NodeJS.ProcessEnv)).toBe('off');
    expect(mail.mode({ RESEND_API_KEY: 'k' } as never)).toBe('off');
    expect(mail.mode({ RESEND_API_KEY: 'k', RESEND_FROM_EMAIL: 'a@b.test' } as never)).toBe('resend');
    expect(mail.mode({ RESEND_API_KEY: 'k', RESEND_FROM_EMAIL: 'a@b.test', MAIL_DEV_MODE: 'true' } as never)).toBe('log');
  });

  it('stops the sixth email to one person in a day', () => {
    const now = new Date('2027-01-04T12:00:00Z');
    const note = (hoursAgo: number, notes = `${EMAIL_NOTE.sent}x`) => ({ notes, created_at: new Date(now.getTime() - hoursAgo * 3600_000) });
    expect(() => assertUnderDailyLimit([note(1), note(2), note(3), note(4), note(30), note(1, 'phoned')], now)).not.toThrow();
    expect(() => assertUnderDailyLimit([note(1), note(2), note(3), note(4), note(5)], now)).toThrow('already been emailed');
  });
});

/** Against a REAL PostgreSQL with the migrations applied. OFF unless ERP_TEST_DATABASE_URL is a LOCAL database. */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INST = 'absence-spec';

suite('absence emails (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let svc: AbsenceEmailService;
  const send = jest.fn();
  const NOW = new Date('2027-01-04T08:00:00Z'); // 13:30 in India
  const DAY = new Date('2027-01-04T00:00:00Z');
  const students: Record<string, number> = {};
  let sectionId: number;

  const clean = async () => {
    await prisma.attendanceAbsenceEmail.deleteMany({ where: { institute_id: INST } });
    await prisma.attendanceGuardianEmail.deleteMany({ where: { institute_id: INST } });
    await prisma.attendanceStudentRecord.deleteMany({ where: { institute_id: INST } });
    await prisma.attendanceStudent.deleteMany({ where: { institute_id: INST } });
    await prisma.attendanceSection.deleteMany({ where: { institute_id: INST } });
    await prisma.attendanceClass.deleteMany({ where: { institute_id: INST } });
    await prisma.attendanceBranch.deleteMany({ where: { institute_id: INST } });
  };

  beforeAll(async () => {
    const host = new URL(url!).hostname;
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('ERP_TEST_DATABASE_URL must be LOCAL');
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await clean();
    const branch = await prisma.attendanceBranch.create({ data: { institute_id: INST, name: 'Main', code: 'M' } });
    const klass = await prisma.attendanceClass.create({ data: { institute_id: INST, branch_id: branch.branch_id, name: '10', academic_year: '2026-27' } });
    const section = await prisma.attendanceSection.create({ data: { institute_id: INST, class_id: klass.class_id, name: 'A' } });
    sectionId = section.section_id;

    const add = async (key: string, status: 'absent' | 'present', o: { email?: boolean; minutesAgo?: number; approval?: 'pending'; day?: Date } = {}) => {
      const s = await prisma.attendanceStudent.create({ data: { institute_id: INST, section_id: sectionId, admission_no: key, name: key, qr_token: `${INST}-${key}` } });
      students[key] = s.student_id;
      await prisma.attendanceStudentRecord.create({
        data: { institute_id: INST, student_id: s.student_id, section_id: sectionId, attendance_date: o.day ?? DAY, status, approval_status: o.approval ?? 'approved' },
      });
      // updated_at is set by Prisma, so it is backdated directly
      await prisma.$executeRaw`UPDATE attendance_student_records SET updated_at = ${new Date(NOW.getTime() - (o.minutesAgo ?? 60) * 60_000)} WHERE student_id = ${s.student_id}`;
      if (o.email !== false) await prisma.attendanceGuardianEmail.create({ data: { institute_id: INST, student_id: s.student_id, email: `${key}@parents.test` } });
    };
    await add('due', 'absent');
    await add('present', 'present');
    await add('noemail', 'absent', { email: false });
    await add('justmarked', 'absent', { minutesAgo: 5 });
    await add('unapproved', 'absent', { approval: 'pending' });
    await add('yesterday', 'absent', { day: new Date('2027-01-03T00:00:00Z') });

    const scope = { reachOf: async () => ({}), student: () => ({}), assertWritable: async () => undefined };
    svc = new AbsenceEmailService(prisma as never, scope as never, { send, mode: () => 'resend' } as never);
  });
  afterAll(async () => {
    if (prisma) {
      await clean();
      await prisma.$disconnect();
    }
  });

  it('mails only a settled, approved absence of today with a parent address, once', async () => {
    send.mockResolvedValue('sent');
    await expect(svc.sweep(NOW)).resolves.toEqual({ due: 1, sent: 1, failed: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ to: 'due@parents.test', subject: 'Absent on 2027-01-04: due' });
    await expect(svc.sweep(NOW)).resolves.toEqual({ due: 0, sent: 0, failed: 0 });
  });

  it('tries a failed one again, three times at most', async () => {
    send.mockReset().mockRejectedValue(new Error('down'));
    await svc.save({ institute_id: INST, eddva_user_id: 'u' } as never, [{ student_id: students.noemail, email: ' New@Parents.test ' }]);
    for (let i = 0; i < 5; i++) await svc.sweep(NOW);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[0][0].to).toBe('new@parents.test');
    const list = await svc.list({ institute_id: INST } as never, sectionId);
    expect(list.students.find((s) => s.name === 'noemail')?.last_absence_email).toEqual({ date: '2027-01-04', status: 'failed' });
  });

  it("does not save addresses for another institute's student", async () => {
    await expect(svc.save({ institute_id: 'someone-else', eddva_user_id: 'u' } as never, [{ student_id: students.due, email: 'x@y.test' }])).rejects.toThrow('not found');
    await svc.save({ institute_id: INST, eddva_user_id: 'u' } as never, [{ student_id: students.due, email: null }]);
    await expect(prisma.attendanceGuardianEmail.count({ where: { student_id: students.due } })).resolves.toBe(0);
  });
});
