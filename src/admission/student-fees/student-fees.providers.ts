import type { Provider, Type } from '@nestjs/common';
import { FeeLookupService } from './common/fee-lookup.service';
import { FeeEngineService } from './common/fee-engine.service';
import { FeeSettingsService } from './config/fee-settings.service';
import {
  BranchesService,
  FeeCategoriesService,
  InstallmentPlansService,
  StudentFeeStructuresService,
} from './config/fee-config.services';
import {
  BranchesController,
  FeeCategoriesController,
  FeeSettingsController,
  InstallmentPlansController,
  StudentFeeStructuresController,
} from './config/fee-config.controllers';
import { FeeLedgerService } from './ledger/fee-ledger.service';
import { FeePaymentsService } from './payments/fee-payments.service';
import { FeeConcessionsService } from './concessions/fee-concessions.service';
import { FeeRefundsService } from './refunds/fee-refunds.service';
import { FeeDashboardService } from './dashboard/fee-dashboard.service';
import { FeeReportsService } from './reports/fee-reports.service';
import { FeeRemindersService } from './scheduler/fee-reminders.service';
import { FeeScheduler } from './scheduler/fee.scheduler';
import { ParentAuthService } from './parent/parent-auth.service';
import { ParentJwtGuard } from './parent/parent-jwt.guard';
import { ParentAccountsService } from './parent/parent-accounts.service';
import { ParentPortalService } from './parent/parent-portal.service';
import { FeeOnlineService } from './parent/fee-online.service';
import { ParentPortalController } from './parent/parent-portal.controller';
import {
  FeeConcessionsController,
  FeeLedgerController,
  FeePaymentsController,
  FeeRefundsController,
  FeeReportsController,
  ParentAccountsController,
} from './fee-operations.controllers';
import { FeeStructureApprovalController, FeeStructureApprovalService } from './config/fee-structure-approval';

/**
 * Student Fee Management, registered inside the Admission module (it relies on
 * Admission's own auth, audit, numbering and notification providers).
 */
export const STUDENT_FEE_CONTROLLERS: Type<unknown>[] = [
  BranchesController,
  FeeCategoriesController,
  InstallmentPlansController,
  StudentFeeStructuresController,
  FeeStructureApprovalController,
  FeeSettingsController,
  FeeLedgerController,
  FeePaymentsController,
  FeeConcessionsController,
  FeeRefundsController,
  FeeReportsController,
  ParentAccountsController,
  ParentPortalController,
];

export const STUDENT_FEE_PROVIDERS: Provider[] = [
  FeeLookupService,
  FeeSettingsService,
  FeeEngineService,
  BranchesService,
  FeeCategoriesService,
  InstallmentPlansService,
  StudentFeeStructuresService,
  FeeStructureApprovalService,
  FeeLedgerService,
  FeePaymentsService,
  FeeConcessionsService,
  FeeRefundsService,
  FeeDashboardService,
  FeeReportsService,
  FeeRemindersService,
  FeeScheduler,
  ParentAuthService,
  ParentJwtGuard,
  ParentAccountsService,
  ParentPortalService,
  FeeOnlineService,
];
