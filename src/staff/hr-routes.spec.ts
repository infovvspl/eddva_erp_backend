import 'reflect-metadata';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { PERMISSION_MODULES } from '../platform-auth/contract/permission-modules';
import { PLATFORM_PERMISSION_METADATA } from '../platform-auth/require-platform-permission';
import { DashboardController } from './dashboard/dashboard.controller';
import { DepartmentsController } from './departments/departments.controller';
import { StaffMembersController } from './directory/staff-members.controller';
import { LeaveApplicationsController } from './leave-applications/leave-applications.controller';
import { LeaveBalancesController } from './leave-balances/leave-balances.controller';
import { LeaveTypesController } from './leave-types/leave-types.controller';
import { LmsTeachersController } from './lms-sync/lms-teachers.controller';
import { PayrollRunsController } from './payroll/payroll-runs.controller';
import { SalaryStructuresController } from './payroll/salary-structures.controller';
import { StaffNotificationsController } from './notifications/staff-notifications.controller';
import { StaffSelfServiceController } from './self-service/staff-self-service.controller';
import { StaffDynamicRolesController } from './roles-permissions/staff-dynamic-roles.controller';

/**
 * Every Staff / HR route that accepts a platform token asks for a platform permission, so a branch-scoped platform user can never
 * reach one by accident, and a route added later without one is caught here. Pay data and set-up need their own keys.
 * The module's own login, the teacher self-service, notifications and the dynamic roles stay on the module login only.
 */
const WIRED = [DepartmentsController, StaffMembersController, LeaveTypesController, LeaveBalancesController, LeaveApplicationsController, SalaryStructuresController, PayrollRunsController, DashboardController, LmsTeachersController];
const LEGACY_ONLY = [StaffNotificationsController, StaffSelfServiceController, StaffDynamicRolesController];

type Req = { key: string; scope?: string; anyBranch?: boolean; branchFrom?: unknown };
const routesOf = (controllers: Array<new (...a: never[]) => unknown>) =>
  controllers.flatMap((c) =>
    Object.getOwnPropertyNames(c.prototype)
      .filter((n) => n !== 'constructor' && Reflect.getMetadata(METHOD_METADATA, (c.prototype as Record<string, unknown>)[n] as object) !== undefined)
      .map((n) => {
        const fn = (c.prototype as Record<string, unknown>)[n] as object;
        return { controller: c.name, handler: n, method: Reflect.getMetadata(METHOD_METADATA, fn) as number, req: Reflect.getMetadata(PLATFORM_PERMISSION_METADATA, fn) as Req | undefined };
      }),
  );
const routes = routesOf(WIRED as never);
const by = (controller: string) => routes.filter((r) => r.controller === controller);

describe('Staff / HR routes and platform permissions', () => {
  it('there are routes to check (the controllers were found)', () => expect(routes.length).toBeGreaterThanOrEqual(35));

  it.each(routes.map((r) => [`${r.controller}.${r.handler}`, r]))('%s asks for a platform permission that exists in the contract and belongs to erp.hr', (_n, r) => {
    const route = r as (typeof routes)[number];
    expect(route.req).toBeDefined();
    const entry = PERMISSION_MODULES[route.req!.key];
    expect(entry).toBeDefined();
    expect(entry.module).toBe('erp.hr');
  });

  it('set-up (departments, leave types, leave-balance sync) that CHANGES something needs the institute-wide config key', () => {
    const changing = [...by('DepartmentsController'), ...by('LeaveTypesController')].filter((r) => r.method !== 0);
    const sync = by('LeaveBalancesController').filter((r) => r.method !== 0);
    expect(changing.length + sync.length).toBeGreaterThanOrEqual(7);
    for (const r of [...changing, ...sync]) expect(r.req).toMatchObject({ key: 'erp.hr.config.manage', scope: 'all' });
  });

  it('payroll runs: generate, finalise and pay need the institute-wide run key (one run covers every branch); reads are per branch', () => {
    for (const r of by('PayrollRunsController')) {
      if (r.method === 0) expect(r.req).toMatchObject({ key: 'erp.hr.payroll.view', scope: 'branch', anyBranch: true });
      else expect(r.req).toMatchObject({ key: 'erp.hr.payroll.run', scope: 'all' });
    }
  });

  it('pay data (salary structures) needs the salary keys, never the member keys', () => {
    for (const r of by('SalaryStructuresController')) expect(r.req!.key).toBe(r.method === 0 ? 'erp.hr.salary.view' : 'erp.hr.salary.manage');
  });

  it('adding a staff member can name a branch; every other staff, leave and dashboard route is filtered by branch, never tenant-level by accident', () => {
    const create = by('StaffMembersController').find((r) => r.handler === 'create')!;
    expect(create.req).toMatchObject({ key: 'erp.hr.member.manage', branchFrom: { body: 'branch_id' }, anyBranch: true });
    for (const r of [...by('StaffMembersController').filter((x) => x.handler !== 'create' && x.handler !== 'importFromLms'), ...by('LeaveApplicationsController'), ...by('DashboardController')]) {
      expect(r.req!.anyBranch).toBe(true);
      expect(r.req!.scope).toBe('branch');
    }
  });

  it('the routes left on the module login only carry no platform permission (a platform token cannot reach them by accident)', () => {
    for (const r of routesOf(LEGACY_ONLY as never)) expect(r.req).toBeUndefined();
  });
});
