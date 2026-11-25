import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { FeeReportsService } from './fee-reports.service';
import { ClassWiseReportQueryDto } from './dto/report-query.dto';
import { StudentFeesJwtGuard } from '../auth/student-fees-jwt.guard';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { FeeActor } from '../common/fee-actor';
import { FeeUser } from '../auth/student-fees-user.decorator';

@ApiTags('Student Fees / Reports')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(StudentFeesJwtGuard))
@Controller('api/student-fees/reports')
export class FeeReportsController {
  constructor(private readonly svc: FeeReportsService) {}

  @RequirePlatformPermission('erp.fees.report.view', { scope: 'branch', anyBranch: true })
  @Get('class-wise')
  @ApiOperation({ summary: 'Fee collection broken down by class for one academic year' })
  classWise(@FeeUser() actor: FeeActor, @Query() query: ClassWiseReportQueryDto) {
    return this.svc.classWise(actor, query.academic_year);
  }
}
