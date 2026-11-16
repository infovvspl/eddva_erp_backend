import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../prisma/prisma.service';
import { PlatformTokenGuard } from './platform-token.guard';
import { RequirePlatformPermission } from './require-platform-permission';
import { platformAccessOf, scopeFilter } from './scope-filter';

/**
 * The proof that the mechanism works end to end (WP3b): one read-only route a platform token can call, guarded by
 * `erp.sample.view` (module erp.front_office), listing Front Office departments through scopeFilter(). It exists so the
 * guard, the grants and the scope filter can be exercised against a real token and a real database before any real
 * Front Office or Admission route is opened to platform tokens (WP3d). With PLATFORM_TOKEN_ENABLED off it does not exist (404).
 */
@ApiTags('Platform sample')
@ApiBearerAuth()
@UseGuards(PlatformTokenGuard)
@Controller('api/platform/sample')
export class PlatformSampleController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('departments')
  @RequirePlatformPermission('erp.sample.view', { anyBranch: true })
  @ApiOperation({ summary: 'Sample: Front Office departments the platform user may see (scope-filtered)' })
  async departments(@Req() request: unknown) {
    const access = platformAccessOf(request);
    const rows = await this.prisma.frontOfficeDepartment.findMany({
      where: scopeFilter(request, 'FrontOfficeDepartment'),
      select: { department_id: true, name: true, branch_id: true },
      orderBy: { department_id: 'asc' },
    });
    return {
      user: access.userRef,
      instituteId: access.instituteId,
      effectiveScope: access.effectiveScope,
      departments: rows,
    };
  }
}
