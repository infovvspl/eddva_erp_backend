import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { BiometricService } from '../biometric/biometric.service';
import { AttendanceCalendarService } from '../setup/calendar.service';
import { AttendanceEngineService } from '../common/attendance-engine.service';
import { AttendanceNotificationService } from '../common/attendance-notification.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { connectivityOf } from '../biometric/biometric.service';
import { hhmmToMinutes, localParts, toDateOnly } from '../common/attendance-time.util';

/** Staff day is closed out (auto-absent) once the institute-local clock passes this. */
const STAFF_CLOSE_MINUTES = 22 * 60;
/** Students are closed out this long after the school day ends. */
const STUDENT_CLOSE_GRACE_MINUTES = 30;

/**
 * Background sweeps on the app's existing @nestjs/schedule setup. Both are
 * idempotent and guarded against overlapping runs:
 *  - punch retry: re-matches unprocessed device punches (e.g. after a roster fix).
 *  - auto-absent: only for institutes that switched `auto_mark_absent` on — marks
 *    everyone with no record for today absent (or leave, if approved) on working days.
 */
@Injectable()
export class AttendanceScheduler {
  private readonly logger = new Logger(AttendanceScheduler.name);
  private punchSweepRunning = false;
  private absentSweepRunning = false;
  private deviceSweepRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly biometric: BiometricService,
    private readonly calendar: AttendanceCalendarService,
    private readonly engine: AttendanceEngineService,
    private readonly notifications: AttendanceNotificationService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async punchRetrySweep() {
    if (this.punchSweepRunning) return;
    this.punchSweepRunning = true;
    try {
      const r = await this.biometric.reprocess(undefined, 500);
      if (r.processed > 0) this.logger.log(`Biometric retry sweep: ${r.processed} punch(es) matched`);
    } catch (err) {
      this.logger.error('Biometric retry sweep failed', err as Error);
    } finally {
      this.punchSweepRunning = false;
    }
  }

  /**
   * Raises one in-app alert per device that has gone silent for longer than the institute's
   * offline threshold, at most once every 6 hours per device so a dead device doesn't spam the outbox.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async deviceOfflineSweep() {
    if (this.deviceSweepRunning) return;
    this.deviceSweepRunning = true;
    try {
      const devices = await this.prisma.attendanceBiometricDevice.findMany({ where: { is_active: true, last_seen_at: { not: null } } });
      if (devices.length === 0) return;
      const thresholds = new Map(
        (await this.prisma.attendanceSetting.findMany({ where: { institute_id: { in: [...new Set(devices.map((d) => d.institute_id))] } } })).map((s) => [s.institute_id, s.device_offline_after_minutes]),
      );
      const since = new Date(Date.now() - 6 * 60 * 60000);
      for (const d of devices) {
        const { connectivity, minutes_since_seen } = connectivityOf(d, thresholds.get(d.institute_id) ?? 15);
        if (connectivity !== 'offline') continue;
        const recent = await this.prisma.attendanceNotification.findFirst({
          where: { institute_id: d.institute_id, event_type: 'device_offline', entity_id: d.device_id, created_at: { gte: since } },
        });
        if (recent) continue;
        await this.notifications.notify({
          instituteId: d.institute_id,
          entityType: ATTENDANCE_ENTITY.DEVICE,
          entityId: d.device_id,
          eventType: 'device_offline',
          message: `Biometric device "${d.name}" has not been heard from for ${minutes_since_seen} minute(s)`,
        });
      }
    } catch (err) {
      this.logger.error('Device offline sweep failed', err as Error);
    } finally {
      this.deviceSweepRunning = false;
    }
  }

  @Cron(CronExpression.EVERY_30_MINUTES)
  async autoAbsentSweep() {
    if (this.absentSweepRunning) return;
    this.absentSweepRunning = true;
    try {
      const institutes = await this.prisma.attendanceSetting.findMany({ where: { auto_mark_absent: true } });
      for (const s of institutes) {
        const local = localParts(new Date(), s.timezone);
        const day = toDateOnly(local.date);
        const calStudents = (await this.calendar.classifyRange(s.institute_id, day, day, 'students')).get(local.date);
        const calStaff = (await this.calendar.classifyRange(s.institute_id, day, day, 'staff')).get(local.date);

        if (calStudents?.kind === 'working' && local.minutes >= hhmmToMinutes(s.student_end_time) + STUDENT_CLOSE_GRACE_MINUTES) {
          await this.closeStudents(s.institute_id, day, local.date);
        }
        if (calStaff?.kind === 'working' && local.minutes >= STAFF_CLOSE_MINUTES) {
          await this.closeStaff(s.institute_id, day, local.date);
        }
      }
    } catch (err) {
      this.logger.error('Auto-absent sweep failed', err as Error);
    } finally {
      this.absentSweepRunning = false;
    }
  }

  private async closeStudents(instituteId: string, day: Date, ymdDate: string) {
    const students = await this.prisma.attendanceStudent.findMany({
      where: { institute_id: instituteId, status: 'active', records: { none: { attendance_date: day, subject_key: 0 } } },
      select: { student_id: true, section_id: true },
    });
    if (students.length === 0) return;
    const leave = await this.engine.approvedLeaveDays(instituteId, 'student', students.map((s) => s.student_id), day, day);
    const res = await this.prisma.attendanceStudentRecord.createMany({
      data: students.map((s) => ({
        institute_id: instituteId,
        student_id: s.student_id,
        section_id: s.section_id,
        attendance_date: day,
        subject_key: 0,
        status: leave.get(s.student_id)?.has(ymdDate) ? ('leave' as const) : ('absent' as const),
        source: 'system' as const,
        remarks: 'Auto-marked at end of day (no attendance recorded)',
      })),
      skipDuplicates: true,
    });
    if (res.count > 0) this.logger.log(`Auto-absent: ${res.count} student record(s) closed for ${instituteId} on ${ymdDate}`);
  }

  private async closeStaff(instituteId: string, day: Date, ymdDate: string) {
    const employees = await this.prisma.attendanceEmployee.findMany({
      where: { institute_id: instituteId, status: 'active', records: { none: { attendance_date: day } } },
      select: { employee_id: true },
    });
    if (employees.length === 0) return;
    const leave = await this.engine.approvedLeaveDays(instituteId, 'employee', employees.map((e) => e.employee_id), day, day);
    const res = await this.prisma.attendanceStaffRecord.createMany({
      data: employees.map((e) => ({
        institute_id: instituteId,
        employee_id: e.employee_id,
        attendance_date: day,
        status: leave.get(e.employee_id)?.has(ymdDate) ? ('leave' as const) : ('absent' as const),
        source: 'system' as const,
        remarks: 'Auto-marked at end of day (no attendance recorded)',
      })),
      skipDuplicates: true,
    });
    if (res.count > 0) this.logger.log(`Auto-absent: ${res.count} staff record(s) closed for ${instituteId} on ${ymdDate}`);
  }
}
