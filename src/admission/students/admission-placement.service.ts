import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface PlacementInput { enrollmentNumber: string; className: string | null; sectionName: string | null; sectionId: string | null; rollNo: string | null }

/**
 * Applies a placement the LMS sent (promotion, or a change of class, section or roll number). The ERP's copy of the student
 * follows: the applicant's profile (what the Students list shows) and their Student Fees record, which moves into the Fee
 * class of the new class (same academic year) so the new class's fee terms apply to them from now on.
 */
@Injectable()
export class AdmissionPlacementService {
  private readonly logger = new Logger(AdmissionPlacementService.name);
  constructor(private readonly prisma: PrismaService) {}

  async apply(instituteId: string, students: PlacementInput[]): Promise<{ applied: number; unknown: string[] }> {
    const unknown: string[] = [];
    let applied = 0;
    for (const s of students) {
      try {
        const done = await this.prisma.$transaction(async (tx) => this.one(tx, instituteId, s));
        if (done) applied++; else unknown.push(s.enrollmentNumber);
      } catch (err) {
        this.logger.warn(`Placement for ${s.enrollmentNumber} failed: ${(err as Error).message}`);
        unknown.push(s.enrollmentNumber);
      }
    }
    return { applied, unknown };
  }

  private async one(tx: Prisma.TransactionClient, instituteId: string, s: PlacementInput): Promise<boolean> {
    const c = await tx.admissionConfirmation.findFirst({
      where: { enrollment_number: s.enrollmentNumber, status: 'confirmed', application: { institute_id: instituteId } },
      include: { application: { include: { applicant: true } } },
    });
    if (!c) return false;
    const a = c.application.applicant;
    const profile = { ...((a.profile ?? {}) as Record<string, unknown>) };
    const set = (k: string, v: string | null) => { if (v) profile[k] = v; else delete profile[k]; };
    set('currentClassName', s.className); set('sectionName', s.sectionName); set('sectionId', s.sectionId); set('rollNo', s.rollNo);
    await tx.admissionApplicant.update({ where: { applicant_id: a.applicant_id }, data: { profile: profile as Prisma.InputJsonValue } });

    const fee = await tx.feeStudent.findUnique({ where: { institute_id_enrollment_number: { institute_id: instituteId, enrollment_number: s.enrollmentNumber } }, include: { class: true } });
    if (fee) {
      let classId = fee.class_id;
      if (s.className && s.className !== fee.class.name) {
        const where = { institute_id_name_academic_year: { institute_id: instituteId, name: s.className, academic_year: fee.class.academic_year } };
        const cls = (await tx.feeClass.findUnique({ where })) ?? (await tx.feeClass.create({ data: { institute_id: instituteId, name: s.className, academic_year: fee.class.academic_year } }));
        classId = cls.class_id;
      }
      await tx.feeStudent.update({ where: { student_id: fee.student_id }, data: { class_id: classId, roll_no: s.rollNo ?? fee.roll_no } });
    }
    return true;
  }
}
