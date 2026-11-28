import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceEngineService } from '../common/attendance-engine.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { BusinessException } from '../common/business-exception';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';

@Injectable()
export class QrScanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: AttendanceEngineService,
    private readonly audit: AttendanceAuditService,
  ) {}

  async scan(actor: AttendancePlatformUser, token: string, at?: string) {
    // Scoped to the scanner's institute: a code from another school simply doesn't exist here.
    const student = await this.prisma.attendanceStudent.findFirst({
      where: { qr_token: token.trim(), institute_id: actor.institute_id },
      include: { section: { select: { name: true, class: { select: { name: true } } } } },
    });
    if (!student) throw new NotFoundException('Unknown or revoked QR code');
    if (student.status !== 'active') throw new BusinessException('STUDENT_INACTIVE', `${student.name} is inactive`);

    const when = at ? new Date(at) : new Date();
    if (when.getTime() > Date.now() + 5 * 60000) throw new BusinessException('FUTURE_TIME', 'Cannot record a time in the future');

    const result = await this.engine.studentPunch(actor.institute_id, student, when, 'qr');
    if (result.action !== 'duplicate') {
      await this.audit.log(actor, {
        entityType: ATTENDANCE_ENTITY.STUDENT_RECORD,
        entityId: String(result.record.record_id),
        action: `qr_${result.action}`,
      });
    }
    return {
      action: result.action,
      student: {
        student_id: student.student_id,
        name: student.name,
        admission_no: student.admission_no,
        class: student.section.class.name,
        section: student.section.name,
      },
      record: result.record,
    };
  }
}
