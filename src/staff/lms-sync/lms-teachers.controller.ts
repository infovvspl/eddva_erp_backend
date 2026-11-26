import { Controller, Get, InternalServerErrorException, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { StaffLmsSyncService } from './staff-lms-sync.service';
import { StaffJwtGuard } from '../auth/staff-jwt.guard';
import { StaffInstituteAdminViewOnlyGuard } from '../auth/staff-institute-admin-view-only.guard';
import { StaffPermissionsGuard } from '../auth/staff-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { StaffUser } from '../auth/staff-user.decorator';
import type { StaffPlatformUser } from '../auth/staff-auth.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

@ApiTags('Staff / LMS Teachers (read-only)')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(StaffJwtGuard, StaffInstituteAdminViewOnlyGuard, StaffPermissionsGuard))
@Controller('api/staff/lms-teachers')
export class LmsTeachersController {
  constructor(
    private readonly lmsSync: StaffLmsSyncService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * 24 Nov 2026: where this institute's teachers come from. "import": a school (this page lists the LMS teachers to import by
   * hand, from the school database). "lms-sync": a coaching institute: teachers come from the LMS on their own (a teacher is
   * an employee), so the web hides this page. An institute the ERP does not know through the platform counts as "import".
   */
  @Get('source')
  @RequirePlatformPermission('erp.hr.member.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'read' })
  @ApiOperation({ summary: "Where this institute's teachers come from: import (school) or lms-sync (coaching)" })
  async source(@StaffUser() actor: StaffPlatformUser): Promise<{ source: 'import' | 'lms-sync' }> {
    const tenant = await this.prisma.erpTenant.findUnique({ where: { institute_id: actor.institute_id }, select: { edition: true } });
    return { source: tenant?.edition === 'COACHING' ? 'lms-sync' : 'import' };
  }

  @Get()
  @RequirePlatformPermission('erp.hr.member.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'read' })
  @ApiOperation({
    summary:
      "Every teacher that already exists in the LMS for this institute, flagged with whether a matching ERP staff record exists. Read-only — doesn't create or import anything.",
  })
  async list(@StaffUser() actor: StaffPlatformUser) {
    try {
      return await this.lmsSync.listLmsTeachers(actor.institute_id);
    } catch (err) {
      throw new InternalServerErrorException((err as Error).message);
    }
  }
}
