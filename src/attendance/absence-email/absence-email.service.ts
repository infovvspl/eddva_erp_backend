import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ErpMailService } from '../../common/mail/erp-mail.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';

/** ERP_ABSENCE_EMAIL (default OFF): parents are emailed when their child is marked absent. */
export function absenceEmailEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.ERP_ABSENCE_EMAIL ?? '').trim().toLowerCase() === 'true';
}

/** A mark is left this long before it is mailed, so a mistake can be corrected first. */
export const SETTLE_MINUTES = 15;
const MAX_ATTEMPTS = 3;

interface Due {
  institute_id: string;
  student_id: number;
  attendance_date: Date;
  name: string;
  email: string;
}

@Injectable()
export class AbsenceEmailService {
  private readonly logger = new Logger(AbsenceEmailService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: AttendanceScopeService,
    private readonly mail: ErpMailService,
  ) {}

  /** The students of one section with the parent's email, only inside the caller's branches. */
  async list(actor: AttActor, sectionId: number) {
    const reach = await this.scope.reachOf(actor);
    const students = await this.prisma.attendanceStudent.findMany({
      where: { AND: [{ institute_id: actor.institute_id, section_id: sectionId, status: 'active' }, this.scope.student(reach)] },
      select: { student_id: true, name: true, admission_no: true, guardian_name: true },
      orderBy: { name: 'asc' },
    });
    const ids = students.map((s) => s.student_id);
    const emails = await this.prisma.attendanceGuardianEmail.findMany({ where: { institute_id: actor.institute_id, student_id: { in: ids } } });
    const sent = await this.prisma.attendanceAbsenceEmail.findMany({
      where: { institute_id: actor.institute_id, student_id: { in: ids } },
      orderBy: { attendance_date: 'desc' },
      take: 500,
    });
    return {
      sending: absenceEmailEnabled() && this.mail.mode() === 'resend',
      students: students.map((s) => {
        const last = sent.find((e) => e.student_id === s.student_id);
        return {
          ...s,
          email: emails.find((e) => e.student_id === s.student_id)?.email ?? null,
          last_absence_email: last ? { date: last.attendance_date.toISOString().slice(0, 10), status: last.status } : null,
        };
      }),
    };
  }

  /** Sets or clears (null) parents' addresses. Every student must be within the caller's branches, or nothing is saved. */
  async save(actor: AttActor, entries: { student_id: number; email: string | null }[]) {
    const reach = await this.scope.reachOf(actor);
    const wanted = new Map(entries.map((e) => [e.student_id, e.email?.trim().toLowerCase() || null]));
    const students = await this.prisma.attendanceStudent.findMany({
      where: { AND: [{ institute_id: actor.institute_id, student_id: { in: [...wanted.keys()] } }, this.scope.student(reach)] },
      select: { student_id: true, section: { select: { class: { select: { branch_id: true } } } } },
    });
    if (students.length !== wanted.size) throw new NotFoundException('Student not found');
    for (const branchId of new Set(students.map((s) => s.section.class.branch_id))) await this.scope.assertWritable(actor, branchId);

    await this.prisma.$transaction(
      [...wanted].map(([student_id, email]) =>
        email
          ? this.prisma.attendanceGuardianEmail.upsert({
              where: { student_id },
              create: { institute_id: actor.institute_id, student_id, email, updated_by: actor.eddva_user_id },
              update: { email, updated_by: actor.eddva_user_id },
            })
          : this.prisma.attendanceGuardianEmail.deleteMany({ where: { student_id, institute_id: actor.institute_id } }),
      ),
    );
    return { saved: wanted.size };
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async sweepJob() {
    if (this.running || !absenceEmailEnabled() || this.mail.mode() === 'off') return;
    this.running = true;
    try {
      await this.sweep();
    } catch (err) {
      this.logger.error('Absence email sweep failed', err as Error);
    } finally {
      this.running = false;
    }
  }

  /**
   * Today's approved absences (the institute's own today) that have settled, have a parent's address and were not mailed yet.
   * One email per student per day, claimed in the database before it is sent, so two runs never both send.
   */
  async sweep(now = new Date(), limit = 200) {
    const settled = new Date(now.getTime() - SETTLE_MINUTES * 60_000);
    const due = await this.prisma.$queryRaw<Due[]>`
      SELECT DISTINCT r.institute_id, r.student_id, r.attendance_date, s.name, g.email
        FROM attendance_student_records r
        JOIN attendance_students s ON s.student_id = r.student_id AND s.institute_id = r.institute_id AND s.status = 'active'
        JOIN attendance_guardian_emails g ON g.student_id = r.student_id AND g.institute_id = r.institute_id
        LEFT JOIN attendance_settings st ON st.institute_id = r.institute_id
        LEFT JOIN attendance_absence_emails e ON e.student_id = r.student_id AND e.attendance_date = r.attendance_date
       WHERE r.status = 'absent' AND r.approval_status = 'approved'
         AND r.attendance_date = (${now}::timestamptz AT TIME ZONE COALESCE(st.timezone, 'Asia/Kolkata'))::date
         AND r.updated_at <= (${settled}::timestamptz AT TIME ZONE 'UTC')
         AND (e.id IS NULL OR (e.status = 'failed' AND e.attempts < ${MAX_ATTEMPTS}))
       ORDER BY r.institute_id, r.student_id
       LIMIT ${limit}`;

    let sent = 0;
    let failed = 0;
    for (const d of due) {
      const key = { student_id_attendance_date: { student_id: d.student_id, attendance_date: d.attendance_date } };
      // claim: a new row, or a failed one taken back for another try
      const created = await this.prisma.attendanceAbsenceEmail.createMany({
        data: [{ institute_id: d.institute_id, student_id: d.student_id, attendance_date: d.attendance_date, status: 'sending', attempts: 1 }],
        skipDuplicates: true,
      });
      if (!created.count) {
        const retried = await this.prisma.attendanceAbsenceEmail.updateMany({
          where: { student_id: d.student_id, attendance_date: d.attendance_date, status: 'failed', attempts: { lt: MAX_ATTEMPTS } },
          data: { status: 'sending', attempts: { increment: 1 } },
        });
        if (!retried.count) continue;
      }
      const date = d.attendance_date.toISOString().slice(0, 10);
      try {
        const status = await this.mail.send({
          to: d.email,
          subject: `Absent on ${date}: ${d.name}`,
          text: `Dear Parent,\n\n${d.name} was marked absent on ${date}.\n\nIf you did not expect this, please contact the institute.\n`,
        });
        await this.prisma.attendanceAbsenceEmail.update({ where: key, data: { status, sent_at: now } });
        sent++;
      } catch {
        await this.prisma.attendanceAbsenceEmail.update({ where: key, data: { status: 'failed' } });
        failed++;
      }
    }
    return { due: due.length, sent, failed };
  }
}
