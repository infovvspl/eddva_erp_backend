import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam } from '@nestjs/swagger';
import { AccountsJwtGuard } from '../auth/accounts-jwt.guard';
import { AccountsInstituteAdminViewOnlyGuard } from '../auth/accounts-institute-admin-view-only.guard';
import { AccountsPermissionsGuard } from '../auth/accounts-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AccountsUser } from '../auth/accounts-user.decorator';
import type { AccActor } from '../common/acc-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { AccountsPlatformUser } from '../auth/accounts-auth.service';
import { FinancialYearsService } from './financial-years.service';
import { ClosingService } from '../closing/closing.service';
import { CreateFinancialYearDto } from './dto/create-financial-year.dto';

@ApiTags('Accounts / Financial Years')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AccountsJwtGuard, AccountsInstituteAdminViewOnlyGuard, AccountsPermissionsGuard))
@Controller('api/accounts/financial-years')
export class FinancialYearsController {
  constructor(
    private readonly financialYearsService: FinancialYearsService,
    private readonly closingService: ClosingService,
  ) {}

  @Post()
  @RequirePermission({ resource: 'financial_years', action: 'create' })
  @ApiOperation({ summary: 'Create a financial year' })
  @RequirePlatformPermission('erp.accounts.config.manage', { scope: 'all' })
  create(@Body() dto: CreateFinancialYearDto, @AccountsUser() user: AccActor) {
    return this.financialYearsService.create(dto, user);
  }

  @Get()
  @RequirePermission({ resource: 'financial_years', action: 'read' })
  @ApiOperation({ summary: 'List financial years' })
  @RequirePlatformPermission('erp.accounts.config.view', { scope: 'branch', anyBranch: true })
  findAll(@AccountsUser() user: AccActor) {
    return this.financialYearsService.findAll(user);
  }

  @Get(':id')
  @RequirePermission({ resource: 'financial_years', action: 'read' })
  @ApiOperation({ summary: 'Get a financial year' })
  @ApiParam({ name: 'id' })
  @RequirePlatformPermission('erp.accounts.config.view', { scope: 'branch', anyBranch: true })
  findOne(@Param('id') id: string, @AccountsUser() user: AccActor) {
    return this.financialYearsService.findOne(id, user);
  }

  @Post(':id/close')
  @RequirePermission({ resource: 'financial_years', action: 'close' })
  @ApiOperation({ summary: 'Close a financial year — computes and snapshots closing balances for every ledger account, then freezes the year' })
  @ApiParam({ name: 'id' })
  @RequirePlatformPermission('erp.accounts.year.close', { scope: 'all' })
  close(@Param('id') id: string, @AccountsUser() user: AccActor) {
    return this.closingService.closeFinancialYear(id, user);
  }
}
