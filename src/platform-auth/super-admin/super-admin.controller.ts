import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { SUPER_ADMIN_PROPERTY, SuperAdminGuard } from './super-admin.guard';
import { SuperAdminClaims } from './super-admin-token';

/**
 * Read-only admin endpoints for a platform Super Admin (contracts/openapi/erp-internal.v1.yaml). They do not exist (404)
 * unless ERP_SUPER_ADMIN_TOKEN is on, and they accept only a Super Admin token with aud=erp.
 */
@ApiTags('Platform Super Admin')
@ApiBearerAuth()
@UseGuards(SuperAdminGuard)
@Controller('api/platform/admin')
export class SuperAdminController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('tenants')
  @ApiOperation({ summary: "The ERP's tenant registry with its branches (read only)" })
  async tenants() {
    const rows = await this.prisma.erpTenant.findMany({ include: { branches: { orderBy: { code: 'asc' } } }, orderBy: [{ created_at: 'asc' }, { id: 'asc' }] });
    return rows.map((t) => ({
      platformTenantId: t.platform_tenant_id,
      instituteId: t.institute_id,
      slug: t.slug,
      name: t.name,
      edition: t.edition,
      status: t.status,
      branches: t.branches.map((b) => ({ platformBranchId: b.platform_branch_id, code: b.code, name: b.name, status: b.status })),
    }));
  }

  @Get('whoami')
  @ApiOperation({ summary: 'The verified Super Admin user and session' })
  whoami(@Req() request: Record<string, unknown>) {
    const c = request[SUPER_ADMIN_PROPERTY] as SuperAdminClaims;
    return { sub: c.sub, sid: c.sid, amr: c.amr };
  }
}
