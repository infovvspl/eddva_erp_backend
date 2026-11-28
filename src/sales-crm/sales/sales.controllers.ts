import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CrmJwtGuard } from '../auth/crm-jwt.guard';
import { CrmPermissionsGuard } from '../auth/crm-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { CrmUser } from '../auth/crm-user.decorator';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import {
  CancelSaleDto,
  CreateSaleDto,
  CrmSalesService,
  PaymentDto,
  SaleQueryDto,
  UpdateSaleDto,
} from './sales.service';
import {
  CalculateCommissionDto,
  CommissionIdsDto,
  CommissionPlanDto,
  CommissionQueryDto,
  CrmCommissionsService,
  PayCommissionDto,
  UpdateCommissionPlanDto,
} from './commissions.service';

const guards = [CrmJwtGuard, CrmPermissionsGuard];

@ApiTags('Sales CRM / Sales & Revenue')
@ApiBearerAuth()
@UseGuards(...guards)
@Controller('api/sales-crm/sales')
export class SalesController {
  constructor(private readonly svc: CrmSalesService) {}

  @Get()
  @RequirePermission({ resource: 'sales', action: 'read' })
  @ApiOperation({ summary: 'Booked sales with paid / outstanding amounts' })
  list(@CrmUser() u: CrmPlatformUser, @Query() q: SaleQueryDto) {
    return this.svc.list(u, q);
  }

  @Post()
  @RequirePermission({ resource: 'sales', action: 'create' })
  @ApiOperation({
    summary:
      'Book a sale directly (repeat business); conversions book theirs automatically',
  })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: CreateSaleDto) {
    return this.svc.create(u, dto);
  }

  @Get(':id')
  @RequirePermission({ resource: 'sales', action: 'read' })
  get(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.get(u, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'sales', action: 'update' })
  @ApiOperation({
    summary:
      'Edit a sale (blocked once the salesperson’s commission for that month is approved)',
  })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSaleDto,
  ) {
    return this.svc.update(u, id, dto);
  }

  @Post(':id/cancel')
  @RequirePermission({ resource: 'sales', action: 'cancel' })
  @ApiOperation({
    summary:
      'Cancel a sale; it stops counting towards revenue, targets and commission',
  })
  cancel(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CancelSaleDto,
  ) {
    return this.svc.cancel(u, id, dto);
  }

  @Post(':id/payments')
  @RequirePermission({ resource: 'sales', action: 'update' })
  @ApiOperation({
    summary:
      'Record a payment received against the sale (cannot exceed what is outstanding)',
  })
  addPayment(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PaymentDto,
  ) {
    return this.svc.addPayment(u, id, dto);
  }

  @Delete(':id/payments/:paymentId')
  @RequirePermission({ resource: 'sales', action: 'update' })
  removePayment(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('paymentId', ParseIntPipe) paymentId: number,
  ) {
    return this.svc.removePayment(u, id, paymentId);
  }
}

@ApiTags('Sales CRM / Commission')
@ApiBearerAuth()
@UseGuards(...guards)
@Controller('api/sales-crm/commission-plans')
export class CommissionPlansController {
  constructor(private readonly svc: CrmCommissionsService) {}

  @Get()
  @RequirePermission({ resource: 'commission_plans', action: 'read' })
  list(@CrmUser() u: CrmPlatformUser) {
    return this.svc.listPlans(u.institute_id);
  }

  @Post()
  @RequirePermission({ resource: 'commission_plans', action: 'create' })
  @ApiOperation({
    summary:
      'Create a flat-percentage or slab (marginal bracket) commission plan',
  })
  create(@CrmUser() u: CrmPlatformUser, @Body() dto: CommissionPlanDto) {
    return this.svc.createPlan(u, dto);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'commission_plans', action: 'update' })
  update(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateCommissionPlanDto,
  ) {
    return this.svc.updatePlan(u, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'commission_plans', action: 'delete' })
  remove(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deletePlan(u, id);
  }
}

@ApiTags('Sales CRM / Commission')
@ApiBearerAuth()
@UseGuards(...guards)
@Controller('api/sales-crm/commissions')
export class CommissionsController {
  constructor(private readonly svc: CrmCommissionsService) {}

  @Get()
  @RequirePermission({ resource: 'commissions', action: 'read' })
  @ApiOperation({ summary: 'Monthly commission statements' })
  list(@CrmUser() u: CrmPlatformUser, @Query() q: CommissionQueryDto) {
    return this.svc.list(u, q);
  }

  @Post('calculate')
  @RequirePermission({ resource: 'commissions', action: 'calculate' })
  @ApiOperation({
    summary:
      'Calculate (or recalculate drafts of) a month’s commission from booked sales, targets and plans',
  })
  calculate(
    @CrmUser() u: CrmPlatformUser,
    @Body() dto: CalculateCommissionDto,
  ) {
    return this.svc.calculate(u, dto);
  }

  @Post('approve')
  @RequirePermission({ resource: 'commissions', action: 'approve' })
  @ApiOperation({
    summary:
      'Approve draft statements (locks that month’s sales for those people)',
  })
  approve(@CrmUser() u: CrmPlatformUser, @Body() dto: CommissionIdsDto) {
    return this.svc.approve(u, dto);
  }

  @Post('reopen')
  @RequirePermission({ resource: 'commissions', action: 'approve' })
  @ApiOperation({ summary: 'Send approved (unpaid) statements back to draft' })
  reopen(@CrmUser() u: CrmPlatformUser, @Body() dto: CommissionIdsDto) {
    return this.svc.reopen(u, dto);
  }

  @Post('pay')
  @RequirePermission({ resource: 'commissions', action: 'pay' })
  @ApiOperation({ summary: 'Mark approved statements as paid' })
  pay(@CrmUser() u: CrmPlatformUser, @Body() dto: PayCommissionDto) {
    return this.svc.pay(u, dto);
  }
}
