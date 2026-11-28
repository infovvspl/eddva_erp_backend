import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceSettingsService } from '../setup/settings.service';
import { StaffAttendanceService } from '../staff-attendance/staff-attendance.service';
import { addDays, attendancePercentage, localParts, toDateOnly, ymd } from '../common/attendance-time.util';
import { connectivityOf } from '../biometric/biometric.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';

@Injectable()
export class AttendanceDashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: AttendanceSettingsService,
    private readonly staff: StaffAttendanceService,
    private readonly scope: AttendanceScopeService,
  ) {}

  async summary(actor: AttActor) {
    const instituteId = actor.institute_id;
    const r = await this.scope.reachOf(actor);
    const section = this.scope.section(r);
    const person = this.scope.person(r);
    const s = await this.settings.get(instituteId);
    const today = localParts(new Date(), s.timezone).date;
    const day = toDateOnly(today);
    const trendFrom = addDays(day, -6);

    const [
      totalStudents,
      todayByStatus,
      lateToday,
      trendRows,
      staffToday,
      pendingStudent,
      pendingStaff,
      pendingCorrections,
      pendingLeaves,
      devices,
      unprocessed,
    ] = await Promise.all([
      this.prisma.attendanceStudent.count({ where: { AND: [this.scope.student(r)], institute_id: instituteId, status: 'active' } }),
      this.prisma.attendanceStudentRecord.groupBy({
        by: ['status'],
        where: { institute_id: instituteId, section, attendance_date: day, subject_key: 0, approval_status: 'approved' },
        _count: { _all: true },
      }),
      this.prisma.attendanceStudentRecord.count({
        where: { institute_id: instituteId, section, attendance_date: day, subject_key: 0, approval_status: 'approved', late_minutes: { gt: 0 } },
      }),
      this.prisma.attendanceStudentRecord.groupBy({
        by: ['attendance_date', 'status'],
        where: { institute_id: instituteId, section, attendance_date: { gte: trendFrom, lte: day }, subject_key: 0, approval_status: 'approved' },
        _count: { _all: true },
      }),
      this.staff.daily(actor, today, {}),
      this.prisma.attendanceStudentRecord.count({ where: { institute_id: instituteId, section, approval_status: 'pending' } }),
      this.prisma.attendanceStaffRecord.count({ where: { institute_id: instituteId, employee: this.scope.employee(r), approval_status: 'pending' } }),
      this.prisma.attendanceCorrection.count({ where: { AND: [person], institute_id: instituteId, status: 'pending' } }),
      this.prisma.attendanceLeave.count({ where: { AND: [person], institute_id: instituteId, status: 'pending' } }),
      this.prisma.attendanceBiometricDevice.findMany({
        where: { AND: [this.scope.device(r)], institute_id: instituteId, is_active: true },
        select: { device_id: true, name: true, is_active: true, last_seen_at: true },
      }),
      this.prisma.attendanceBiometricPunch.count({ where: { institute_id: instituteId, device: this.scope.device(r), processed: false } }),
    ]);

    const counts = { present: 0, absent: 0, half_day: 0, leave: 0 };
    for (const g of todayByStatus) if (g.status in counts) counts[g.status as keyof typeof counts] = g._count._all;
    const marked = counts.present + counts.absent + counts.half_day + counts.leave;

    const trend = Array.from({ length: 7 }, (_, i) => {
      const d = ymd(addDays(trendFrom, i));
      const c = { present: 0, absent: 0, half_day: 0 };
      for (const r of trendRows) {
        if (ymd(r.attendance_date) === d && r.status in c) c[r.status as keyof typeof c] = r._count._all;
      }
      return { date: d, ...c, percentage: attendancePercentage(c) };
    });

    const lastSeen = devices.reduce<Date | null>((latest, d) => (d.last_seen_at && (!latest || d.last_seen_at > latest) ? d.last_seen_at : latest), null);

    return {
      date: today,
      students: {
        total: totalStudents,
        ...counts,
        late: lateToday,
        unmarked: Math.max(0, totalStudents - marked),
        percentage: attendancePercentage(counts),
      },
      staff: staffToday,
      pending: {
        student_marks: pendingStudent,
        staff_marks: pendingStaff,
        corrections: pendingCorrections,
        leaves: pendingLeaves,
      },
      biometric: {
        active_devices: devices.length,
        offline_devices: devices.filter((d) => connectivityOf(d, s.device_offline_after_minutes).connectivity === 'offline').length,
        last_seen_at: lastSeen,
        unprocessed_punches: unprocessed,
      },
      trend,
    };
  }
}
