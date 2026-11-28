import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

/** What every fee screen needs to know about a student: who, which class/branch, which intake. */
export const CONFIRMATION_INCLUDE = {
  application: {
    select: {
      application_id: true,
      application_number: true,
      institute_id: true,
      session_id: true,
      program_id: true,
      applicant: {
        select: {
          applicant_id: true,
          name: true,
          email: true,
          phone: true,
          guardian_name: true,
          guardian_contact: true,
        },
      },
      program: {
        select: {
          program_id: true,
          name: true,
          level: true,
          branch_id: true,
          branch: { select: { branch_id: true, name: true } },
        },
      },
      session: { select: { session_id: true, name: true } },
    },
  },
} satisfies Prisma.AdmissionConfirmationInclude;

export type FeeStudent = Prisma.AdmissionConfirmationGetPayload<{ include: typeof CONFIRMATION_INCLUDE }>;

/**
 * Institute-scoped existence checks for the fee module. A row belonging to
 * another institute is reported as "not found", never leaked.
 */
@Injectable()
export class FeeLookupService {
  constructor(private readonly prisma: PrismaService) {}

  private db(tx?: Prisma.TransactionClient): Prisma.TransactionClient {
    return tx ?? this.prisma;
  }

  /** An enrolled student (any status — callers decide whether a cancelled admission is acceptable). */
  async student(instituteId: string, confirmationId: number, tx?: Prisma.TransactionClient): Promise<FeeStudent> {
    const row = await this.db(tx).admissionConfirmation.findFirst({
      where: {
        confirmation_id: confirmationId,
        application: { institute_id: instituteId, deleted_at: null },
      },
      include: CONFIRMATION_INCLUDE,
    });
    if (!row) throw new NotFoundException(`Student #${confirmationId} not found`);
    return row;
  }

  /**
   * Serialises money operations on one student: concurrent payments, refunds
   * and adjustments queue here and then re-read fresh balances. MUST be called
   * inside a `$transaction`.
   */
  async lockStudent(instituteId: string, confirmationId: number, tx: Prisma.TransactionClient): Promise<FeeStudent> {
    const locked = await tx.$queryRaw<Array<{ confirmation_id: number }>>(Prisma.sql`
      SELECT c.confirmation_id
      FROM admission_confirmations c
      JOIN admission_applications a ON a.application_id = c.application_id
      WHERE c.confirmation_id = ${confirmationId} AND a.institute_id = ${instituteId} AND a.deleted_at IS NULL
      FOR UPDATE OF c
    `);
    if (locked.length === 0) throw new NotFoundException(`Student #${confirmationId} not found`);
    return this.student(instituteId, confirmationId, tx);
  }

  async branch(instituteId: string, id: number, tx?: Prisma.TransactionClient) {
    const row = await this.db(tx).admissionBranch.findFirst({ where: { branch_id: id, institute_id: instituteId } });
    if (!row) throw new NotFoundException(`Branch #${id} not found`);
    return row;
  }

  async category(instituteId: string, id: number, tx?: Prisma.TransactionClient) {
    const row = await this.db(tx).studentFeeCategory.findFirst({ where: { category_id: id, institute_id: instituteId } });
    if (!row) throw new NotFoundException(`Fee category #${id} not found`);
    return row;
  }

  async plan(instituteId: string, id: number, tx?: Prisma.TransactionClient) {
    const row = await this.db(tx).studentFeeInstallmentPlan.findFirst({
      where: { plan_id: id, institute_id: instituteId },
      include: { items: { orderBy: { installment_no: 'asc' } } },
    });
    if (!row) throw new NotFoundException(`Installment plan #${id} not found`);
    return row;
  }

  async charge(instituteId: string, id: number, tx?: Prisma.TransactionClient) {
    const row = await this.db(tx).studentFeeCharge.findFirst({ where: { charge_id: id, institute_id: instituteId } });
    if (!row) throw new NotFoundException(`Fee charge #${id} not found`);
    return row;
  }

  async payment(instituteId: string, id: number, tx?: Prisma.TransactionClient) {
    const row = await this.db(tx).studentFeePayment.findFirst({ where: { payment_id: id, institute_id: instituteId } });
    if (!row) throw new NotFoundException(`Payment #${id} not found`);
    return row;
  }
}
