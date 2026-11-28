import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceEngineService } from '../common/attendance-engine.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { BusinessException } from '../common/business-exception';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';

@Injectable()
export class QrScanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: AttendanceEngineService,
    private readonly audit: AttendanceAuditService,
    private readonly scope: AttendanceScopeService,
  ) {}

  async scan(actor: AttActor, token: string, at?: string) {
    // Scoped to the scanner's institute, and on a platform sign-in to their branches: a code from another school or another branch
    // simply doesn't exist here.
    const r = await this.scope.reachOf(actor);
    const student = await this.prisma.attendanceStudent.findFirst({
      where: { AND: [{ qr_token: token.trim(), institute_id: actor.institute_id }, this.scope.student(r)] },
      include: { section: { select: { name: true, class: { select: { name: true, branch_id: true } } } } },
    });
    if (!student) throw new NotFoundException('Unknown or revoked QR code');
    await this.scope.assertWritable(actor, student.section.class.branch_id);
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
