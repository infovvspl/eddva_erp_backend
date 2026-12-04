import { Body, Controller, Get, Injectable, NotFoundException, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt } from 'class-validator';
import { PrismaService } from '../../../prisma/prisma.service';
import { AdmissionInstituteAdminViewOnlyGuard } from '../../auth/admission-institute-admin-view-only.guard';
import { AdmissionJwtGuard } from '../../auth/admission-jwt.guard';
import { AdmissionPermissionsGuard } from '../../auth/admission-permissions.guard';
import type { AdmissionPlatformUser } from '../../auth/admission-auth.service';
import { AdmissionUser } from '../../auth/admission-user.decorator';
import { RequirePermission } from '../../auth/require-permissions.decorator';
import { isAdmissionAdmin } from '../../common/admission-access.service';
import { AdmissionAuditService } from '../../common/admission-audit.service';
import { ADM_ENTITY } from '../../common/admission-entities';
import { BusinessException } from '../../common/business-exception';

/**
 * ERP_FEE_STRUCTURE_APPROVAL (default OFF): fee lines must be approved before fees are raised from them. While it is on, generating
 * fees for a year stops if ANY active line of that year awaits approval: leaving only the unapproved one out would silently bill a
 * lower-priority line instead (a branch or class amount in place of a pending student waiver).
 */
export function feeStructureApprovalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.ERP_FEE_STRUCTURE_APPROVAL ?? '').trim().toLowerCase() === 'true';
}

const LINE = {
  category: { select: { name: true } },
  installment_plan: { select: { items: { select: { installment_no: true, percentage: true, due_date: true } } } },
} as const;

interface Line {
  structure_id: number;
  amount: { toString(): string };
  due_date: Date;
  installment_plan_id: number | null;
  installment_plan?: { items: { installment_no: number; percentage: { toString(): string }; due_date: Date }[] } | null;
}

/** What was approved. A change to the amount, the due date or the instalments makes the line wait for approval again. */
export function lineFingerprint(line: Line): string {
  const items = [...(line.installment_plan?.items ?? [])]
    .sort((a, b) => a.installment_no - b.installment_no)
    .map((i) => `${i.installment_no}:${Number(i.percentage.toString())}:${i.due_date.toISOString().slice(0, 10)}`);
  return [Number(line.amount.toString()).toFixed(2), line.due_date.toISOString().slice(0, 10), line.installment_plan_id ?? '', items.join(',')].join('|');
}

@Injectable()
export class FeeStructureApprovalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AdmissionAuditService,
  ) {}

  /** The active lines of a year, each with whether it is approved as it stands now. */
  async list(instituteId: string, sessionId: number) {
    const lines = await this.prisma.studentFeeStructure.findMany({
      where: { institute_id: instituteId, session_id: sessionId, is_active: true },
      include: LINE,
      orderBy: { structure_id: 'asc' },
    });
    const done = await this.prisma.studentFeeStructureApproval.findMany({
      where: { institute_id: instituteId, structure_id: { in: lines.map((l) => l.structure_id) } },
    });
    const byId = new Map(done.map((a) => [a.structure_id, a]));
    return lines.map((l) => {
      const a = byId.get(l.structure_id);
      const approved = !!a && a.fingerprint === lineFingerprint(l);
      return {
        structure_id: l.structure_id,
        category: l.category.name,
        scope: l.scope,
        amount: l.amount,
        due_date: l.due_date,
        approved,
        approved_by: approved ? a.approved_by : null,
        approved_at: approved ? a.approved_at : null,
      };
    });
  }

  /** Approves the named lines. Whoever added a line cannot approve it, unless they are an institute admin. */
  async approve(actor: AdmissionPlatformUser, ids: number[]) {
    const inst = actor.institute_id;
    const wanted = [...new Set(ids)];
    const lines = await this.prisma.studentFeeStructure.findMany({ where: { institute_id: inst, structure_id: { in: wanted } }, include: LINE });
    if (lines.length !== wanted.length) throw new NotFoundException('Fee structure line not found');
    const own = lines.filter((l) => l.created_by && l.created_by === actor.eddva_user_id);
    if (own.length && !isAdmissionAdmin(actor)) {
      throw new BusinessException('SELF_APPROVAL_NOT_ALLOWED', 'You cannot approve a fee line you added yourself.');
    }
    for (const line of lines) {
      const data = { institute_id: inst, fingerprint: lineFingerprint(line), approved_by: actor.eddva_user_id, approved_at: new Date() };
      await this.prisma.studentFeeStructureApproval.upsert({
        where: { structure_id: line.structure_id },
        create: { structure_id: line.structure_id, ...data },
        update: data,
      });
      await this.audit.log(actor, { entityType: ADM_ENTITY.FEE_LINE, entityId: String(line.structure_id), action: 'approve', metadata: { amount: line.amount.toString() } });
    }
    return { approved: lines.length };
  }
}

export class ApproveFeeLinesDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsInt({ each: true })
  structure_ids: number[];
}

// Old-style ERP logins only, like the other student-fee routes: no platform permission is declared for approving.
@ApiTags('Admission / Fee Structure Approval')
@ApiBearerAuth()
@UseGuards(AdmissionJwtGuard, AdmissionInstituteAdminViewOnlyGuard, AdmissionPermissionsGuard)
@Controller('api/admission/student-fees/structure-approvals')
export class FeeStructureApprovalController {
  constructor(private readonly svc: FeeStructureApprovalService) {}

  private assertOn(): void {
    if (!feeStructureApprovalEnabled()) throw new NotFoundException('Cannot GET this route');
  }

  @Get()
  @RequirePermission({ resource: 'student_fee_structures', action: 'read' })
  @ApiOperation({ summary: 'The fee lines of an academic year and whether each is approved' })
  list(@AdmissionUser() user: AdmissionPlatformUser, @Query('session_id', ParseIntPipe) sessionId: number) {
    this.assertOn();
    return this.svc.list(user.institute_id, sessionId);
  }

  @Post()
  @RequirePermission({ resource: 'student_fee_structures', action: 'approve' })
  @ApiOperation({ summary: 'Approve fee lines (fees can then be raised from them)' })
  approve(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: ApproveFeeLinesDto) {
    this.assertOn();
    return this.svc.approve(user, dto.structure_ids);
  }
}
