import { Controller, Get, Post, Body, Param, Query, ParseIntPipe, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam } from '@nestjs/swagger';
import { FeePaymentsService } from './fee-payments.service';
import { RecordFeePaymentDto, QueryFeePaymentDto } from './dto/payment.dto';
import { StudentFeesJwtGuard } from '../auth/student-fees-jwt.guard';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { FeeActor } from '../common/fee-actor';
import { FeeUser } from '../auth/student-fees-user.decorator';

@ApiTags('Student Fees / Payments')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(StudentFeesJwtGuard))
@Controller('api/student-fees/payments')
export class FeePaymentsController {
  constructor(private readonly svc: FeePaymentsService) {}

  @RequirePlatformPermission('erp.fees.payment.record', { scope: 'branch', anyBranch: true })
  @Post()
  @ApiOperation({ summary: 'Record a fee payment for a student against a fee structure' })
  record(@FeeUser() actor: FeeActor, @Body() dto: RecordFeePaymentDto) {
    return this.svc.record(actor, dto);
  }

  @RequirePlatformPermission('erp.fees.payment.view', { scope: 'branch', anyBranch: true })
  @Get()
  @ApiOperation({ summary: 'List payments, filterable by student/class/academic year' })
  findAll(@FeeUser() actor: FeeActor, @Query() query: QueryFeePaymentDto) {
    return this.svc.findAll(actor, query);
  }

  @RequirePlatformPermission('erp.fees.payment.view', { scope: 'branch', anyBranch: true })
  @Get('students/:studentId/balance')
  @ApiOperation({ summary: "A student's fee position across every term for their class" })
  @ApiParam({ name: 'studentId', example: 1 })
  balanceForStudent(@FeeUser() actor: FeeActor, @Param('studentId', ParseIntPipe) studentId: number) {
    return this.svc.balanceForStudent(actor, studentId);
  }

  @RequirePlatformPermission('erp.fees.payment.view', { scope: 'branch', anyBranch: true })
  @Get(':id')
  @ApiOperation({ summary: 'Get a payment (receipt) by id' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@FeeUser() actor: FeeActor, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(actor, id);
  }
}
