import 'reflect-metadata';

// the reports controller reaches the PDF service, which loads the (ESM-only) browser library; the routes spec never renders a PDF
jest.mock('puppeteer', () => ({}));

import { METHOD_METADATA } from '@nestjs/common/constants';
import { PERMISSION_MODULES } from '../platform-auth/contract/permission-modules';
import { PLATFORM_PERMISSION_METADATA } from '../platform-auth/require-platform-permission';
import { AccountGroupsController } from './account-groups/account-groups.controller';
import { AccountMappingsController } from './account-mappings/account-mappings.controller';
import { VoucherAttachmentsController } from './attachments/attachments.controller';
import { AccountsAuthController } from './auth/accounts-auth.controller';
import { CostCentersController } from './cost-centers/cost-centers.controller';
import { AccountsDashboardController } from './dashboard/accounts-dashboard.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { FinancialYearsController } from './financial-years/financial-years.controller';
import { LedgerAccountsController } from './ledger-accounts/ledger-accounts.controller';
import { AccountsReportsController } from './ledger/reports.controller';
import { AccountsDynamicRolesController } from './roles-permissions/accounts-dynamic-roles.controller';
import { AccountsPermissionsRegistryController } from './roles-permissions/accounts-permissions-registry.controller';
import { VouchersController } from './vouchers/vouchers.controller';

/**
 * Accounts: the routes that accept a platform token each ask for a platform permission of module erp.accounts, so a branch-scoped
 * platform user can never reach one by accident. Vouchers, attachments, reports and the dashboard are filtered by branch; the chart of
 * accounts, cost centers, financial years and mappings are institute-wide set-up (read by any branch, changed only with a whole-institute
 * grant). Sign-in, roles and permissions, and the second (shadowed) dashboard controller stay on the module login only.
 */
const WIRED = [VouchersController, VoucherAttachmentsController, AccountsReportsController, AccountsDashboardController, AccountGroupsController, LedgerAccountsController, CostCentersController, FinancialYearsController, AccountMappingsController];
const SETUP = ['AccountGroupsController', 'LedgerAccountsController', 'CostCentersController', 'FinancialYearsController', 'AccountMappingsController'];
const LEGACY_ONLY = [AccountsAuthController, AccountsDynamicRolesController, AccountsPermissionsRegistryController, DashboardController];

type Req = { key: string; scope?: string; anyBranch?: boolean; branchFrom?: unknown };
const routesOf = (controllers: Array<new (...a: never[]) => unknown>) =>
  controllers.flatMap((c) =>
    Object.getOwnPropertyNames(c.prototype)
      .filter((n) => n !== 'constructor' && Reflect.getMetadata(METHOD_METADATA, (c.prototype as Record<string, unknown>)[n] as object) !== undefined)
      .map((n) => {
        const fn = (c.prototype as Record<string, unknown>)[n] as object;
        return { id: `${c.name}.${n}`, controller: c.name, handler: n, method: Reflect.getMetadata(METHOD_METADATA, fn) as number, req: Reflect.getMetadata(PLATFORM_PERMISSION_METADATA, fn) as Req | undefined };
      }),
  );
const all = routesOf(WIRED as never);

describe('Accounts routes and platform permissions', () => {
  it('there are routes to check (the controllers were found)', () => expect(all.length).toBeGreaterThanOrEqual(35));

  it.each(all.map((r) => [r.id, r]))('%s asks for a platform permission that exists in the contract and belongs to erp.accounts', (_n, r) => {
    const route = r as (typeof all)[number];
    expect(route.req).toBeDefined();
    const entry = PERMISSION_MODULES[route.req!.key];
    expect(entry).toBeDefined();
    expect(entry.module).toBe('erp.accounts');
  });

  it('a voucher can name its branch when created; every other voucher, report and dashboard route is filtered by branch, never tenant-level by accident', () => {
    const create = all.find((r) => r.id === 'VouchersController.create')!;
    expect(create.req).toMatchObject({ key: 'erp.accounts.voucher.manage', branchFrom: { body: 'branch_id' }, anyBranch: true });
    for (const r of all.filter((x) => !SETUP.includes(x.controller) && x !== create)) {
      expect(r.req!.anyBranch).toBe(true);
      expect(r.req!.scope).toBe('branch');
    }
  });

  it('the institute-wide set-up is read with the config view key of any branch and changed only with a whole-institute grant', () => {
    for (const r of all.filter((x) => SETUP.includes(x.controller))) {
      if (r.method === 0) expect(r.req).toMatchObject({ key: 'erp.accounts.config.view', scope: 'branch', anyBranch: true });
      else if (r.handler === 'close') expect(r.req).toMatchObject({ key: 'erp.accounts.year.close', scope: 'all' });
      else expect(r.req).toMatchObject({ key: 'erp.accounts.config.manage', scope: 'all' });
    }
  });

  it('reading is never behind a manage key, and changing is never behind a view key', () => {
    for (const r of all) {
      const action = r.req!.key.split('.').pop();
      if (r.method === 0) expect(['view']).toContain(action); // GET
      else expect(['view']).not.toContain(action);
    }
  });

  it('the routes left on the module login only carry no platform permission (a platform token cannot reach them by accident)', () => {
    for (const r of routesOf(LEGACY_ONLY as never)) expect(r.req).toBeUndefined();
  });
});
