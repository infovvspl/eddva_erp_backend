import { Body, Controller, Get, Param, ParseIntPipe, Post, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam } from '@nestjs/swagger';
import { TransportJwtGuard } from '../auth/transport-jwt.guard';
import { TransportInstituteAdminViewOnlyGuard } from '../auth/transport-institute-admin-view-only.guard';
import { TransportPermissionsGuard } from '../auth/transport-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { TransportUser } from '../auth/transport-user.decorator';
import type { TrActor } from '../common/tr-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { TransportPlatformUser } from '../auth/transport-auth.service';
import { FeesService } from './fees.service';
import { CreateFeePlanDto } from './dto/create-fee-plan.dto';
import { CreateSubscriptionDto } from './dto/create-subscription.dto';
import { RecordPaymentDto } from './dto/record-payment.dto';

@ApiTags('Transport / Fees')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(TransportJwtGuard, TransportInstituteAdminViewOnlyGuard, TransportPermissionsGuard))
@Controller('api/transport/fees')
export class FeesController {
  constructor(private readonly feesService: FeesService) {}

  @Post('plans')
  @RequirePermission({ resource: 'fees', action: 'manage' })
  @ApiOperation({ summary: 'Create a transport fee plan' })
  @RequirePlatformPermission('erp.transport.config.manage', { scope: 'all' })
  createFeePlan(@Body() dto: CreateFeePlanDto, @TransportUser() user: TrActor) {
    return this.feesService.createFeePlan(user.institute_id, dto, user.eddva_user_id);
  }

  @Get('plans')
  @RequirePermission({ resource: 'fees', action: 'view' })
  @ApiOperation({ summary: 'List transport fee plans' })
  @RequirePlatformPermission('erp.transport.config.view', { scope: 'branch', anyBranch: true })
  getFeePlans(@TransportUser() user: TrActor) {
    return this.feesService.getFeePlans(user.institute_id);
  }

  @Post('passengers/:passengerId/subscriptions/:planId')
  @RequirePermission({ resource: 'fees', action: 'manage' })
  @ApiOperation({ summary: 'Subscribe a passenger to a fee plan' })
  @ApiParam({ name: 'passengerId', example: 1 })
  @ApiParam({ name: 'planId', example: 1 })
  @RequirePlatformPermission('erp.transport.fee.record', { scope: 'branch', anyBranch: true })
  subscribePassenger(
    @TransportUser() user: TrActor,
    @Param('passengerId', ParseIntPipe) passengerId: number,
    @Param('planId', ParseIntPipe) planId: number,
    @Body() dto: CreateSubscriptionDto,
  ) {
    return this.feesService.createSubscription(user.institute_id, passengerId, planId, dto, user.eddva_user_id, user);
  }

  @Get('passengers/:passengerId/subscriptions')
  @RequirePermission({ resource: 'fees', action: 'view' })
  @ApiOperation({ summary: 'Get all fee subscriptions for a passenger' })
  @ApiParam({ name: 'passengerId', example: 1 })
  @RequirePlatformPermission('erp.transport.fee.view', { scope: 'branch', anyBranch: true })
  getSubscriptions(@TransportUser() user: TrActor, @Param('passengerId', ParseIntPipe) passengerId: number) {
    return this.feesService.getPassengerSubscriptions(user.institute_id, passengerId, user);
  }

  @Post('subscriptions/:subscriptionId/payments')
  @RequirePermission({ resource: 'fees', action: 'manage' })
  @ApiOperation({ summary: 'Record a payment against a transport subscription' })
  @ApiParam({ name: 'subscriptionId', example: 1 })
  @RequirePlatformPermission('erp.transport.fee.record', { scope: 'branch', anyBranch: true })
  recordPayment(@TransportUser() user: TrActor, @Param('subscriptionId', ParseIntPipe) subscriptionId: number, @Body() dto: RecordPaymentDto) {
    return this.feesService.recordPayment(user.institute_id, subscriptionId, dto, user.eddva_user_id, user);
  }

  @Get('subscriptions/:subscriptionId/payments')
  @RequirePermission({ resource: 'fees', action: 'view' })
  @ApiOperation({ summary: 'Get payment history for a subscription' })
  @ApiParam({ name: 'subscriptionId', example: 1 })
  @RequirePlatformPermission('erp.transport.fee.view', { scope: 'branch', anyBranch: true })
  getPayments(@TransportUser() user: TrActor, @Param('subscriptionId', ParseIntPipe) subscriptionId: number) {
    return this.feesService.getPayments(user.institute_id, subscriptionId, user);
  }
}
