import { Module } from '@nestjs/common';
import { CrmAuthModule } from './auth/crm-auth.module';
import { CrmRolesPermissionsModule } from './roles-permissions/crm-roles-permissions.module';

import { CrmAuditService } from './common/crm-audit.service';
import { CrmNotificationService } from './common/crm-notification.service';
import { CrmCoreService } from './common/crm-core.service';
import { CrmScopeService } from './common/crm-scope.service';

import { CrmSetupService } from './setup/setup.service';
import { CrmTeamService, CrmTargetsService } from './setup/team.service';
import {
  BranchesController,
  LeadCategoriesController,
  LeadSourcesController,
  LookupsController,
  PipelineController,
  SettingsController,
  TargetsController,
  TeamController,
} from './setup/setup.controllers';

import { CrmLeadsService } from './leads/leads.service';
import {
  CrmContactsService,
  CrmCustomersService,
} from './leads/customers.service';
import {
  ContactsController,
  CustomersController,
  LeadsController,
} from './leads/leads.controllers';

import { CrmTasksService } from './activities/tasks.service';
import { CrmActivitiesService } from './activities/activities.service';
import {
  ActivitiesController,
  TasksController,
} from './activities/activities.controllers';

import { CrmSalesService } from './sales/sales.service';
import { CrmCommissionsService } from './sales/commissions.service';
import {
  CommissionPlansController,
  CommissionsController,
  SalesController,
} from './sales/sales.controllers';

import { CrmReportsService } from './reports/reports.service';
import { CrmReportsController } from './reports/reports.controller';

import {
  CrmDashboardController,
  CrmDashboardService,
} from './dashboard/dashboard.service';
import { CrmMobileController, CrmMobileService } from './mobile/mobile.service';
import { CrmScheduler } from './scheduler/crm.scheduler';
import { CrmFieldRulesService } from './field/field-rules.service';
import { CrmDutyService } from './field/duty.service';
import { CrmVisitsService } from './field/visits.service';
import { CrmTelephonyService } from './field/telephony.service';
import { CrmVisitPhotoStorage } from './field/visit-photo-storage.service';
import {
  FieldController,
  FieldRulesController,
  TelephonyWebhookController,
} from './field/field.controllers';

/**
 * Sales Tracking & CRM — a self-contained island, built like every other business module here:
 * own auth (SSO + direct login, own JWT secret), own dynamic RBAC, own tables, no foreign keys
 * to or calls into any other business module. Salespeople are this module's own users.
 *
 * Covers lead management (creation, assignment, source / category / priority, duplicate
 * detection and merge, status, history, customers and contacts), a configurable sales pipeline,
 * sales tracking (activities, calls, meetings, follow-ups, targets, revenue, commission,
 * salesperson / branch / monthly / yearly reports) and task & follow-up management (assignment,
 * reminders, meetings, pending-activity tracking, overdue escalation, activity history) — for
 * the admin web app and, through `/mobile/*` and `client: "mobile"` sign-in, the salesperson
 * mobile app (offline-safe sync).
 */
@Module({
  imports: [CrmAuthModule, CrmRolesPermissionsModule],
  controllers: [
    LookupsController,
    SettingsController,
    BranchesController,
    LeadSourcesController,
    LeadCategoriesController,
    PipelineController,
    TeamController,
    TargetsController,
    LeadsController,
    CustomersController,
    ContactsController,
    ActivitiesController,
    TasksController,
    SalesController,
    CommissionPlansController,
    CommissionsController,
    CrmReportsController,
    CrmDashboardController,
    CrmMobileController,
    FieldController,
    FieldRulesController,
    TelephonyWebhookController,
  ],
  providers: [
    CrmAuditService,
    CrmNotificationService,
    CrmCoreService,
    CrmScopeService,
    CrmSetupService,
    CrmTeamService,
    CrmTargetsService,
    CrmLeadsService,
    CrmCustomersService,
    CrmContactsService,
    CrmTasksService,
    CrmActivitiesService,
    CrmSalesService,
    CrmCommissionsService,
    CrmReportsService,
    CrmDashboardService,
    CrmMobileService,
    CrmScheduler,
    CrmFieldRulesService,
    CrmDutyService,
    CrmVisitsService,
    CrmTelephonyService,
    CrmVisitPhotoStorage,
  ],
})
export class CrmModule {}
