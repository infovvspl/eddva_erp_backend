import { CanActivate, ExecutionContext, Body, Controller, HttpCode, Injectable, Module, NotFoundException, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { IsInt, IsUUID, Max, Min } from 'class-validator';
import { createHash, timingSafeEqual } from 'node:crypto';
import { chargeBalanceCte } from '../admission/student-fees/common/fee-balance.sql';
import { PrismaService } from '../prisma/prisma.service';

/** ERP_LMS_FIGURES (default OFF): the LMS reads per-branch totals for the institute admin's branch comparison. */
export function lmsFiguresEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.ERP_LMS_FIGURES ?? '').trim().toLowerCase() === 'true';
}

export const LMS_FIGURES_KEY_HEADER = 'x-lms-figures-key';
const digest = (v: string) => createHash('sha256').update(v).digest();

/** Its own key (ERP_LMS_FIGURES_KEY): it opens only this door. Switch off: the route does not exist. No key configured: nothing gets in. */
@Injectable()
export class LmsFiguresKeyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (!lmsFiguresEnabled()) throw new NotFoundException('Cannot POST this route');
    const expected = process.env.ERP_LMS_FIGURES_KEY ?? '';
    const given = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>().headers[LMS_FIGURES_KEY_HEADER];
    if (!expected || typeof given !== 'string' || !timingSafeEqual(digest(expected), digest(given))) {
      throw new UnauthorizedException('Invalid service key');
    }
    return true;
  }
}

export class BranchFiguresDto {
  @IsUUID() platformTenantId: string;
  @IsInt() @Min(7) @Max(365) days: number;
}

export interface ErpBranchFigures {
  /** null: records of no branch, or of a branch the platform does not know. */
  platformBranchId: string | null;
  present: number;
  absent: number;
  halfDay: number;
  salesCount: number;
  salesAmount: number;
  feeBilled: number;
  feeCollected: number;
  feeDue: number;
}

const ZERO = { present: 0, absent: 0, halfDay: 0, salesCount: 0, salesAmount: 0, feeBilled: 0, feeCollected: 0, feeDue: 0 };

/**
 * Totals only: no student, parent or staff member is named. Attendance (approved daily student marks) and sales are of the last
 * `days` days; fees are the position of every open charge today.
 */
@Injectable()
export class BranchFiguresService {
  constructor(private readonly prisma: PrismaService) {}

  async read(dto: BranchFiguresDto, now = new Date()): Promise<{ days: number; branches: ErpBranchFigures[] }> {
    const tenant = await this.prisma.erpTenant.findFirst({
      where: { platform_tenant_id: dto.platformTenantId },
      select: { institute_id: true, branches: { select: { id: true, platform_branch_id: true } } },
    });
    if (!tenant) throw new NotFoundException('This institute is not set up in the ERP.');
    const inst = tenant.institute_id;
    const since = new Date(now.getTime() - dto.days * 86_400_000).toISOString().slice(0, 10);

    const [attendance, sales, fees] = await Promise.all([
      this.prisma.$queryRaw<{ branch: string | null; status: string; n: number }[]>(Prisma.sql`
        SELECT b.erp_branch_id AS branch, r.status::text AS status, COUNT(*)::int AS n
          FROM attendance_student_records r
          JOIN attendance_sections s ON s.section_id = r.section_id AND s.institute_id = r.institute_id
          JOIN attendance_classes c ON c.class_id = s.class_id AND c.institute_id = r.institute_id
          LEFT JOIN attendance_branches b ON b.branch_id = c.branch_id AND b.institute_id = r.institute_id
         WHERE r.institute_id = ${inst} AND r.subject_key = 0 AND r.approval_status = 'approved' AND r.attendance_date >= ${since}::date
         GROUP BY 1, 2`),
      this.prisma.$queryRaw<{ branch: string | null; n: number; amount: number }[]>(Prisma.sql`
        SELECT b.erp_branch_id AS branch, COUNT(*)::int AS n, COALESCE(SUM(x.amount), 0)::float8 AS amount
          FROM crm_sales x
          LEFT JOIN crm_branches b ON b.branch_id = x.branch_id AND b.institute_id = x.institute_id
         WHERE x.institute_id = ${inst} AND x.status = 'active' AND x.sale_date >= ${since}::date
         GROUP BY 1`),
      this.prisma.$queryRaw<{ branch: string | null; billed: number; collected: number; due: number }[]>(Prisma.sql`
        WITH ${chargeBalanceCte(inst)}
        SELECT a.branch_id AS branch, COALESCE(SUM(cb.payable), 0)::float8 AS billed,
               COALESCE(SUM(cb.paid), 0)::float8 AS collected, COALESCE(SUM(cb.due), 0)::float8 AS due
          FROM cb
          JOIN admission_confirmations k ON k.confirmation_id = cb.confirmation_id
          JOIN admission_applications a ON a.application_id = k.application_id AND a.institute_id = ${inst}
         GROUP BY 1`),
    ]);

    // ERP branch id -> platform branch id; only this tenant's branches count
    const platformOf = new Map(tenant.branches.map((b) => [b.id, b.platform_branch_id]));
    const rows = new Map<string | null, ErpBranchFigures>();
    const row = (erpBranch: string | null) => {
      const key = (erpBranch && platformOf.get(erpBranch)) || null;
      let found = rows.get(key);
      if (!found) rows.set(key, (found = { platformBranchId: key, ...ZERO }));
      return found;
    };
    for (const a of attendance) {
      if (a.status === 'present') row(a.branch).present += a.n;
      else if (a.status === 'absent') row(a.branch).absent += a.n;
      else if (a.status === 'half_day') row(a.branch).halfDay += a.n;
    }
    for (const s of sales) {
      const r = row(s.branch);
      r.salesCount += s.n;
      r.salesAmount += s.amount;
    }
    for (const f of fees) {
      const r = row(f.branch);
      r.feeBilled += f.billed;
      r.feeCollected += f.collected;
      r.feeDue += f.due;
    }
    return { days: dto.days, branches: [...rows.values()] };
  }
}

@ApiTags('Branch figures (LMS)')
@UseGuards(LmsFiguresKeyGuard)
@Controller('internal/lms/branch-figures')
export class LmsBranchFiguresController {
  constructor(private readonly svc: BranchFiguresService) {}

  @Post()
  @HttpCode(200)
  read(@Body() dto: BranchFiguresDto) {
    return this.svc.read(dto);
  }
}

@Module({ controllers: [LmsBranchFiguresController], providers: [BranchFiguresService, LmsFiguresKeyGuard] })
export class BranchFiguresModule {}
