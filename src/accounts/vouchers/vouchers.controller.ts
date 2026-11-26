import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { VoucherStatus } from '@prisma/client';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam, ApiQuery } from '@nestjs/swagger';
import { AccountsJwtGuard } from '../auth/accounts-jwt.guard';
import { AccountsInstituteAdminViewOnlyGuard } from '../auth/accounts-institute-admin-view-only.guard';
import { AccountsPermissionsGuard } from '../auth/accounts-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AccountsUser } from '../auth/accounts-user.decorator';
import type { AccActor } from '../common/acc-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { AccountsPlatformUser } from '../auth/accounts-auth.service';
import { VouchersService } from './vouchers.service';
import { CreateVoucherDto } from './dto/create-voucher.dto';
import { UpdateVoucherDto } from './dto/update-voucher.dto';
import { CancelVoucherDto } from './dto/cancel-voucher.dto';

@ApiTags('Accounts / Vouchers')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AccountsJwtGuard, AccountsInstituteAdminViewOnlyGuard, AccountsPermissionsGuard))
@Controller('api/accounts/vouchers')
export class VouchersController {
  constructor(private readonly vouchersService: VouchersService) {}

  @Post()
  @RequirePermission({ resource: 'vouchers', action: 'create' })
  @ApiOperation({ summary: 'Create a draft voucher (Journal/Payment/Receipt/Contra) — validated and balanced, not yet posted' })
  @RequirePlatformPermission('erp.accounts.voucher.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  create(@Body() dto: CreateVoucherDto, @AccountsUser() user: AccActor) {
    return this.vouchersService.create(dto, user);
  }

  @Get()
  @RequirePermission({ resource: 'vouchers', action: 'read' })
  @ApiOperation({ summary: 'List/filter vouchers' })
  @ApiQuery({ name: 'fyId', required: false })
  @ApiQuery({ name: 'status', required: false, enum: VoucherStatus })
  @ApiQuery({ name: 'voucherTypeCode', required: false })
  @ApiQuery({ name: 'dateFrom', required: false })
  @ApiQuery({ name: 'dateTo', required: false })
  @ApiQuery({ name: 'sourceModule', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @RequirePlatformPermission('erp.accounts.voucher.view', { scope: 'branch', anyBranch: true })
  findAll(
    @AccountsUser() user: AccActor,
    @Query('fyId') fyId?: string,
    @Query('status') status?: VoucherStatus,
    @Query('voucherTypeCode') voucherTypeCode?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('sourceModule') sourceModule?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.vouchersService.findAll(
      user,
      { fyId, status, voucherTypeCode, dateFrom, dateTo, sourceModule },
      page ? Number(page) : 1,
      limit ? Number(limit) : 25,
    );
  }

  @Get(':id')
  @RequirePermission({ resource: 'vouchers', action: 'read' })
  @ApiOperation({ summary: 'Get a voucher with its entries, attachments, and reversal linkage' })
  @ApiParam({ name: 'id' })
  @RequirePlatformPermission('erp.accounts.voucher.view', { scope: 'branch', anyBranch: true })
  findOne(@Param('id') id: string, @AccountsUser() user: AccActor) {
    return this.vouchersService.findOne(id, user);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'vouchers', action: 'update' })
  @ApiOperation({ summary: 'Edit a draft voucher (narration, reference, date, and/or a full replacement of its entries) — only while status is DRAFT' })
  @ApiParam({ name: 'id' })
  @RequirePlatformPermission('erp.accounts.voucher.manage', { scope: 'branch', anyBranch: true })
  update(@Param('id') id: string, @Body() dto: UpdateVoucherDto, @AccountsUser() user: AccActor) {
    return this.vouchersService.update(id, dto, user);
  }

  @Post(':id/post')
  @RequirePermission({ resource: 'vouchers', action: 'post' })
  @ApiOperation({ summary: 'Post a draft voucher — appends it to the ledger; irreversible except via cancel/reversal' })
  @ApiParam({ name: 'id' })
  @RequirePlatformPermission('erp.accounts.voucher.post', { scope: 'branch', anyBranch: true })
  post(@Param('id') id: string, @AccountsUser() user: AccActor) {
    return this.vouchersService.post(id, user);
  }

  @Post(':id/cancel')
  @RequirePermission({ resource: 'vouchers', action: 'cancel' })
  @ApiOperation({ summary: 'Cancel a draft voucher, or reverse a posted one with an equal-and-opposite reversal voucher' })
  @ApiParam({ name: 'id' })
  @RequirePlatformPermission('erp.accounts.voucher.cancel', { scope: 'branch', anyBranch: true })
  cancel(@Param('id') id: string, @Body() dto: CancelVoucherDto, @AccountsUser() user: AccActor) {
    return this.vouchersService.cancel(id, dto, user);
  }
}
