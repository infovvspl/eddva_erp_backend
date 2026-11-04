import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * Places an admitted student in Student Fees, in the Fee class that carries their class's term fees: that is how the
 * class's fee structure applies to them. Used by both ways of admitting (the pipeline's confirm and direct admission), so
 * a student is in Student Fees however they came in. The Fee class is named after the Admission program and the
 * academic year after the session, which is how the two modules line up.
 */
@Injectable()
export class AdmissionFeeStudentService {
  async ensure(
    tx: Prisma.TransactionClient,
    p: { instituteId: string; programName: string; academicYear: string; name: string; rollNo?: string | null; guardianName?: string | null; guardianContact?: string | null; enrollmentNumber: string },
  ): Promise<{ className: string; academicYear: string; feeTerms: number }> {
    const where = { institute_id_name_academic_year: { institute_id: p.instituteId, name: p.programName, academic_year: p.academicYear } };
    const cls = (await tx.feeClass.findUnique({ where })) ?? (await tx.feeClass.create({ data: { institute_id: p.instituteId, name: p.programName, academic_year: p.academicYear } }));
    const feeTerms = await tx.feeStructure.count({ where: { institute_id: p.instituteId, class_id: cls.class_id } });
    const existing = await tx.feeStudent.findUnique({ where: { institute_id_enrollment_number: { institute_id: p.instituteId, enrollment_number: p.enrollmentNumber } } });
    if (!existing) {
      await tx.feeStudent.create({
        data: { institute_id: p.instituteId, class_id: cls.class_id, name: p.name, roll_no: p.rollNo ?? null, guardian_name: p.guardianName ?? null, guardian_contact: p.guardianContact ?? null, enrollment_number: p.enrollmentNumber },
      });
    }
    return { className: cls.name, academicYear: cls.academic_year, feeTerms };
  }
}
