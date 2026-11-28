import { BadRequestException, Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { AttendanceAccessService } from '../common/attendance-access.service';
import { StaffScopeQueryDto } from '../common/scope.dto';
import { AttendanceReportsService, REPORT_KEYS } from './reports.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

const FORMATS = ['json', 'xlsx', 'pdf', 'csv'] as const;
type Format = (typeof FORMATS)[number];

@ApiTags('Attendance / Reports')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/reports')
export class AttendanceReportsController {
  constructor(
    private readonly svc: AttendanceReportsService,
    private readonly access: AttendanceAccessService,
  ) {}

  @Get()
  @RequirePermission({ resource: 'reports', action: 'read' })
  @RequirePlatformPermission('erp.attendance.report.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'List the available reports' })
  list() {
    return { reports: REPORT_KEYS, formats: FORMATS };
  }

  @Get(':report')
  @RequirePermission({ resource: 'reports', action: 'read' })
  @RequirePlatformPermission('erp.attendance.report.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Run a report as JSON, or export it as Excel (xlsx), PDF or CSV (the latter need reports:export)',
  })
  @ApiParam({ name: 'report', enum: REPORT_KEYS })
  @ApiQuery({ name: 'format', enum: FORMATS, required: false })
  async run(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Param('report') report: string,
    @Query() q: StaffScopeQueryDto,
    @Query('format') formatRaw: string | undefined,
    @Res() res: Response,
  ) {
    const format = (formatRaw ?? 'json').toLowerCase() as Format;
    if (!FORMATS.includes(format)) throw new BadRequestException(`format must be one of ${FORMATS.join(', ')}`);
    if (format !== 'json') {
      await this.access.assertPermission(actor, 'reports', 'export', "Forbidden: exporting requires the 'export' permission on 'reports'");
    }

    const table = await this.svc.build(actor, report, q);
    if (format === 'json') {
      res.json({ success: true, data: table });
      return;
    }

    const filename = `attendance-${report}-${new Date().toISOString().slice(0, 10)}`;
    if (format === 'xlsx') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
      res.send(await this.svc.toXlsx(table));
    } else if (format === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.pdf"`);
      res.send(await this.svc.toPdf(table));
    } else {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
      res.send(this.svc.toCsv(table));
    }
  }
}
