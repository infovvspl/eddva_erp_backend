import 'reflect-metadata';

// the reports reach the PDF service, which starts a browser library: not needed to read route metadata
jest.mock('puppeteer', () => ({}));

import { METHOD_METADATA } from '@nestjs/common/constants';
import { PERMISSION_MODULES } from '../platform-auth/contract/permission-modules';
import { PLATFORM_PERMISSION_METADATA } from '../platform-auth/require-platform-permission';
import { ActivitiesController, TasksController } from './activities/activities.controllers';
import { CrmAuthController } from './auth/crm-auth.controller';
import { CrmDashboardController } from './dashboard/dashboard.service';
import { FieldController, FieldRulesController, TelephonyWebhookController } from './field/field.controllers';
import { ContactsController, CustomersController, LeadsController } from './leads/leads.controllers';
import { CrmMobileController } from './mobile/mobile.service';
import { CrmReportsController } from './reports/reports.controller';
import { CrmDynamicRolesController } from './roles-permissions/crm-dynamic-roles.controller';
import { CrmPermissionsRegistryController } from './roles-permissions/crm-permissions-registry.controller';
import { CommissionPlansController, CommissionsController, SalesController } from './sales/sales.controllers';
import {
  BranchesController, LeadCategoriesController, LeadSourcesController, LookupsController, PipelineController, SettingsController,
  TargetsController, TeamController,
} from './setup/setup.controllers';

/**
 * Sales CRM: the routes that accept a platform token each ask for a platform permission of module erp.sales, so a branch-scoped platform
 * user can never reach one by accident. Leads, customers, contacts, activities, tasks, sales, commission statements, targets, the team,
 * reports, the dashboard and the managers' field views follow the salespeople of the caller's branches; sources, categories, stages,
 * settings, commission plans, the field rules and the overdue sweep are institute-wide (read by any branch, changed only with a
 * whole-institute grant). Sign-in, the module's own roles and permissions, making/renaming/deleting a module-login branch, the mobile
 * app, a salesperson's own field work (duty, check-in, photos, consent) and the telephony webhook stay on their own login: on the
 * platform, branches and roles are managed there, and a person's location is theirs.
 */
const WIRED = [
  LeadsController, CustomersController, ContactsController, ActivitiesController, TasksController, SalesController, CommissionPlansController,
  CommissionsController, LookupsController, SettingsController, LeadSourcesController, LeadCategoriesController, PipelineController,
  TeamController, TargetsController, CrmReportsController, CrmDashboardController, FieldRulesController,
];
const LEGACY_ONLY = [CrmAuthController, CrmDynamicRolesController, CrmPermissionsRegistryController, CrmMobileController, TelephonyWebhookController];
const BRANCHES_OPEN = ['list'];
/** The field controller: a manager's views are open; a salesperson's own work is not. */
const FIELD_OPEN = ['live', 'route', 'summary', 'site', 'list', 'visit', 'photo', 'review', 'removeSite'];

const WHOLE_INSTITUTE = new Set([
  'erp.sales.commission_plan.manage',
  'erp.sales.lookup.manage',
  'erp.sales.task.sweep',
  'erp.sales.field.manage',
]);

type Req = { key: string; scope?: string; anyBranch?: boolean; branchFrom?: unknown };
const routesOf = (controllers: Array<new (...a: never[]) => unknown>) =>
  controllers.flatMap((c) =>
    Object.getOwnPropertyNames(c.prototype)
      .filter((n) => n !== 'constructor' && Reflect.getMetadata(METHOD_METADATA, (c.prototype as Record<string, unknown>)[n] as object) !== undefined)
      .map((n) => {
        const fn = (c.prototype as Record<string, unknown>)[n] as object;
        return {
          id: `${c.name}.${n}`,
          handler: n,
          method: Reflect.getMetadata(METHOD_METADATA, fn) as number,
          req: Reflect.getMetadata(PLATFORM_PERMISSION_METADATA, fn) as Req | undefined,
        };
      }),
  );

const all = [
  ...routesOf(WIRED as never),
  ...routesOf([BranchesController] as never).filter((r) => BRANCHES_OPEN.includes(r.handler)),
  ...routesOf([FieldController] as never).filter((r) => FIELD_OPEN.includes(r.handler)),
];

describe('Sales CRM routes and platform permissions', () => {
  it('there are routes to check (the controllers were found)', () => expect(all.length).toBeGreaterThanOrEqual(100));

  it.each(all.map((r) => [r.id, r]))('%s asks for a platform permission that exists in the contract and belongs to erp.sales', (_n, r) => {
    const route = r as (typeof all)[number];
    expect(route.req).toBeDefined();
    const entry = PERMISSION_MODULES[route.req!.key];
    expect(entry).toBeDefined();
    expect(entry.module).toBe('erp.sales');
    // the scope the route asks for is one the key allows
    expect(entry.scopes).toContain(route.req!.scope ?? 'own');
  });

  it('institute-wide changes need `all`; every other route is filtered by branch, never tenant-level by accident', () => {
    for (const r of all) {
      if (WHOLE_INSTITUTE.has(r.req!.key)) expect(r.req).toMatchObject({ scope: 'all' });
      else {
        expect(r.req!.anyBranch).toBe(true);
        expect(r.req!.scope).toBe('branch');
      }
    }
  });

  it('no route names a platform branch in the request: the branch of a new record is worked out by the service (a CRM branch mirrors an ERP branch)', () => {
    for (const r of all) expect(r.req!.branchFrom).toBeUndefined();
  });

  // Reads behind a stronger key on purpose: seeing where people are right now, and the field rules / call log (they hold phone numbers
  // and tracking settings).
  const STRONGER_READS: Record<string, string> = {
    'FieldController.live': 'location',
    'FieldRulesController.get': 'manage',
    'FieldRulesController.calls': 'manage',
  };

  it('reading is never behind a manage/approve key, and changing is never behind a view key', () => {
    for (const r of all) {
      const action = r.req!.key.split('.').pop();
      if (r.method === 0) expect([STRONGER_READS[r.id] ?? 'view', 'view']).toContain(action); // GET
      else if (r.id !== 'CrmDashboardController.read') expect(['view']).not.toContain(action); // marking your own notifications read needs only the view key
    }
  });

  it('the routes left as they were carry no platform permission (a platform token cannot reach them by accident)', () => {
    for (const r of routesOf(LEGACY_ONLY as never)) expect(r.req).toBeUndefined();
    for (const r of routesOf([BranchesController] as never).filter((x) => !BRANCHES_OPEN.includes(x.handler))) expect(r.req).toBeUndefined();
    for (const r of routesOf([FieldController] as never).filter((x) => !FIELD_OPEN.includes(x.handler))) expect(r.req).toBeUndefined();
  });

  it('every Sales CRM key in the contract is used by at least one route (no key is promised and never enforced)', () => {
    const used = new Set(all.map((r) => r.req!.key));
    const unused = Object.keys(PERMISSION_MODULES).filter((k) => k.startsWith('erp.sales.') && !used.has(k));
    expect(unused).toEqual([]);
  });
});
