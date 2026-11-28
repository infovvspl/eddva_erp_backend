import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CrmJwtGuard } from '../auth/crm-jwt.guard';
import { CrmPermissionsGuard } from '../auth/crm-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { CrmUser } from '../auth/crm-user.decorator';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { CrmAccessService } from '../common/crm-access.service';
import {
  CrmReportsService,
  REPORT_KEYS,
  ReportQueryDto,
} from './reports.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

const FORMATS = ['json', 'xlsx', 'pdf', 'csv'] as const;
type Format = (typeof FORMATS)[number];

@ApiTags('Sales CRM / Reports')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(CrmJwtGuard, CrmPermissionsGuard))
@Controller('api/sales-crm/reports')
export class CrmReportsController {
  constructor(
    private readonly svc: CrmReportsService,
    private readonly access: CrmAccessService,
  ) {}

  @Get()
  @RequirePermission({ resource: 'reports', action: 'read' })
  @RequirePlatformPermission('erp.sales.report.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'List the available reports' })
  list() {
    return { reports: REPORT_KEYS, formats: FORMATS };
  }

  @Get(':report')
  @RequirePermission({ resource: 'reports', action: 'read' })
  @RequirePlatformPermission('erp.sales.report.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Run a report as JSON, or export it as Excel (xlsx), PDF or CSV (the latter need reports:export)',
  })
  @ApiParam({ name: 'report', enum: REPORT_KEYS })
  @ApiQuery({ name: 'format', enum: FORMATS, required: false })
  async run(
    @CrmUser() actor: CrmPlatformUser,
    @Param('report') report: string,
    @Query() q: ReportQueryDto,
    @Query('format') formatRaw: string | undefined,
    @Res() res: Response,
  ) {
    const format = (formatRaw ?? 'json').toLowerCase() as Format;
    if (!FORMATS.includes(format))
      throw new BadRequestException(
        `format must be one of ${FORMATS.join(', ')}`,
      );
    if (format !== 'json') {
      await this.access.assertPermission(
        actor,
        'reports',
        'export',
        "Forbidden: exporting requires the 'export' permission on 'reports'",
      );
    }
    const table = await this.svc.build(actor, report, q);
    if (format === 'json') {
      res.json({ success: true, data: table });
      return;
    }
    const filename = `sales-crm-${report}-${new Date().toISOString().slice(0, 10)}`;
    if (format === 'xlsx') {
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}.xlsx"`,
      );
      res.send(await this.svc.toXlsx(table));
    } else if (format === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}.pdf"`,
      );
      res.send(await this.svc.toPdf(table));
    } else {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}.csv"`,
      );
      res.send(this.svc.toCsv(table));
    }
  }
}
