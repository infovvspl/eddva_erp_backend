import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * ERP_LEAVE_LINK (default OFF): Staff/HR is the one place for employee leave. An approval there is copied into Attendance as an
 * approved leave, which Attendance's own rules already honour (the daily job, summaries, reports); a cancellation takes it back.
 * Students' leave stays in Attendance.
 */
export function leaveLinkEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.ERP_LEAVE_LINK ?? '').trim().toLowerCase() === 'true';
}

/** How a copied leave is recognised in Attendance (its decision note). */
export const LINK_PREFIX = 'Staff/HR leave #';
export const linkNote = (applicationId: number) => `${LINK_PREFIX}${applicationId}`;

export interface LinkedLeave {
  application_id: number;
  from_date: Date;
  to_date: Date;
  is_half_day: boolean;
  reason?: string | null;
  staff: { staff_id: number; staff_code: string };
}

@Injectable()
export class LeaveAttendanceLinkService {
  private readonly logger = new Logger(LeaveAttendanceLinkService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Safe to repeat. A half day is not copied: Attendance's leave covers whole days only, so only an "absent" mark on that date is
   * turned into a half day. Never fails the approval: what could not be copied is logged.
   */
  async approved(instituteId: string, leave: LinkedLeave, decidedBy: string): Promise<{ employees: number }> {
    if (!leaveLinkEnabled()) return { employees: 0 };
    try {
      const employees = await this.employeesOf(instituteId, leave.staff);
      if (!employees.length) this.logger.warn(`Leave #${leave.application_id}: no attendance employee is matched to staff #${leave.staff.staff_id}`);
      const note = linkNote(leave.application_id);
      for (const { employee_id } of employees) {
        const days = { gte: leave.from_date, lte: leave.to_date };
        if (leave.is_half_day) {
          await this.prisma.attendanceStaffRecord.updateMany({
            where: { institute_id: instituteId, employee_id, status: 'absent', attendance_date: days },
            data: { status: 'half_day', remarks: note },
          });
          continue;
        }
        const already = await this.prisma.attendanceLeave.findFirst({
          where: { institute_id: instituteId, employee_id, status: 'approved', decision_note: note },
          select: { leave_id: true },
        });
        if (!already) {
          await this.prisma.attendanceLeave.create({
            data: {
              institute_id: instituteId, person_type: 'employee', employee_id, from_date: leave.from_date, to_date: leave.to_date,
              reason: leave.reason ?? 'Approved in Staff & HR', status: 'approved', applied_by: decidedBy, decided_by: decidedBy,
              decided_at: new Date(), decision_note: note,
            },
          });
        }
        await this.prisma.attendanceStaffRecord.updateMany({
          where: { institute_id: instituteId, employee_id, status: 'absent', attendance_date: days },
          data: { status: 'leave', remarks: note },
        });
      }
      return { employees: employees.length };
    } catch (e) {
      this.logger.error(`Leave #${leave.application_id} was approved but not copied to attendance: ${(e as Error).message}`);
      return { employees: 0 };
    }
  }

  /** Takes back what the approval put into Attendance. */
  async cancelled(instituteId: string, applicationId: number, decidedBy: string): Promise<void> {
    if (!leaveLinkEnabled()) return;
    try {
      const note = linkNote(applicationId);
      await this.prisma.attendanceLeave.updateMany({
        where: { institute_id: instituteId, status: 'approved', decision_note: note },
        data: { status: 'cancelled', decided_by: decidedBy, decided_at: new Date() },
      });
      await this.prisma.attendanceStaffRecord.updateMany({
        where: { institute_id: instituteId, remarks: note, status: { in: ['leave', 'half_day'] } },
        data: { status: 'absent', remarks: `${note} cancelled` },
      });
    } catch (e) {
      this.logger.error(`Leave #${applicationId} was cancelled but attendance was not updated: ${(e as Error).message}`);
    }
  }

  /** An attendance employee is matched when their "staff id in the Staff module" is the staff number or the staff code. */
  private employeesOf(instituteId: string, staff: { staff_id: number; staff_code: string }) {
    return this.prisma.attendanceEmployee.findMany({
      where: { institute_id: instituteId, staff_ref: { in: [String(staff.staff_id), staff.staff_code] } },
      select: { employee_id: true },
    });
  }
}
