import { Injectable } from '@nestjs/common';
import { Prisma, StudentFeeSettings } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AdmissionPlatformUser } from '../../auth/admission-auth.service';
import { AdmissionAuditService } from '../../common/admission-audit.service';
import { ADM_ENTITY } from '../../common/admission-entities';
import { BusinessException } from '../../common/business-exception';
import type { LateFeeRule } from '../common/fee-math.util';
import { UpdateFeeSettingsDto } from '../dto/config.dto';

@Injectable()
export class FeeSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AdmissionAuditService,
  ) {}

  /** Settings row of an institute, created with defaults on first use (race-safe). */
  async get(instituteId: string, tx?: Prisma.TransactionClient): Promise<StudentFeeSettings> {
    const db = tx ?? this.prisma;
    const found = await db.studentFeeSettings.findUnique({ where: { institute_id: instituteId } });
    if (found) return found;
    try {
      return await db.studentFeeSettings.create({ data: { institute_id: instituteId } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return db.studentFeeSettings.findUniqueOrThrow({ where: { institute_id: instituteId } });
      }
      throw err;
    }
  }

  async update(actor: AdmissionPlatformUser, dto: UpdateFeeSettingsDto) {
    const before = await this.get(actor.institute_id);
    if (dto.reminder_days_before) {
      const days = [...new Set(dto.reminder_days_before)].sort((a, b) => b - a);
      dto.reminder_days_before = days;
    }
    const lateType = dto.late_fee_type ?? before.late_fee_type;
    const lateValue = dto.late_fee_value ?? Number(before.late_fee_value);
    if (lateType === 'percent' && lateValue > 100) {
      throw new BusinessException('INVALID_LATE_FEE', 'A percentage late fee cannot exceed 100.');
    }

    const updated = await this.prisma.studentFeeSettings.update({
      where: { institute_id: actor.institute_id },
      data: {
        late_fee_enabled: dto.late_fee_enabled,
        late_fee_type: dto.late_fee_type,
        late_fee_value: dto.late_fee_value !== undefined ? new Prisma.Decimal(dto.late_fee_value) : undefined,
        late_fee_grace_days: dto.late_fee_grace_days,
        late_fee_cap: dto.late_fee_cap === undefined ? undefined : dto.late_fee_cap === null ? null : new Prisma.Decimal(dto.late_fee_cap),
        allow_partial_payment: dto.allow_partial_payment,
        allow_online_payment: dto.allow_online_payment,
        min_online_amount: dto.min_online_amount !== undefined ? new Prisma.Decimal(dto.min_online_amount) : undefined,
        reminder_days_before: dto.reminder_days_before,
        overdue_reminder_every: dto.overdue_reminder_every,
        receipt_header: dto.receipt_header === undefined ? undefined : dto.receipt_header?.trim() || null,
        receipt_footer: dto.receipt_footer === undefined ? undefined : dto.receipt_footer?.trim() || null,
        updated_by: actor.eddva_user_id,
      },
    });
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.FEE_SETTINGS,
      entityId: actor.institute_id,
      action: 'update',
      metadata: { changes: dto },
    });
    return updated;
  }
}

/** The late-fee part of the settings, in the shape the math helpers take. */
export function lateFeeRuleOf(s: StudentFeeSettings): LateFeeRule {
  return {
    enabled: s.late_fee_enabled,
    type: s.late_fee_type,
    value: Number(s.late_fee_value),
    graceDays: s.late_fee_grace_days,
    cap: s.late_fee_cap === null ? null : Number(s.late_fee_cap),
  };
}
