import 'reflect-metadata';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { PERMISSION_MODULES } from '../platform-auth/contract/permission-modules';
import { PLATFORM_PERMISSION_METADATA } from '../platform-auth/require-platform-permission';
import { AlertsController } from './alerts/alerts.controller';
import { AllotmentsController, TransferRequestsController } from './allotments/allotments.controller';
import { AttendanceController } from './attendance/attendance.controller';
import { HostelAuthController } from './auth/hostel-auth.controller';
import { BlocksController } from './blocks/blocks.controller';
import { ComplaintsController } from './complaints/complaints.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { DisciplineController } from './discipline/discipline.controller';
import { FeePlansController, InvoicesController, PaymentsController } from './fees/fees.controller';
import { GatePassesController } from './gate-passes/gate-passes.controller';
import { MessAttendanceController, MessMenuController } from './mess/mess.controller';
import { HostelNotificationsController } from './notifications/hostel-notifications.controller';
import { ReportsController } from './reports/reports.controller';
import { ResidentsController } from './residents/residents.controller';
import { HostelDynamicRolesController } from './roles-permissions/hostel-dynamic-roles.controller';
import { HostelPermissionsRegistryController } from './roles-permissions/hostel-permissions-registry.controller';
import { BedsController } from './rooms/beds.controller';
import { RoomsController } from './rooms/rooms.controller';
import { VisitorsController } from './visitors/visitors.controller';

/**
 * Hostel: the routes that accept a platform token each ask for a platform permission of module erp.hostel, so a branch-scoped platform
 * user can never reach one by accident. Everything operational is filtered by branch; fee plans and the mess menu are institute-wide
 * set-up (read by any branch, changed only with a whole-institute grant). Sign-in, roles and permissions, and the notification log stay
 * on the module login.
 */
const WIRED = [BlocksController, RoomsController, BedsController, ResidentsController, AllotmentsController, TransferRequestsController, GatePassesController, AttendanceController, VisitorsController, MessMenuController, MessAttendanceController, ComplaintsController, FeePlansController, InvoicesController, PaymentsController, DisciplineController, AlertsController, DashboardController, ReportsController];
const SETUP = ['FeePlansController', 'MessMenuController'];
const LEGACY_ONLY = [HostelAuthController, HostelDynamicRolesController, HostelPermissionsRegistryController, HostelNotificationsController];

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

describe('Hostel routes and platform permissions', () => {
  it('there are routes to check (the controllers were found)', () => expect(all.length).toBeGreaterThanOrEqual(130));

  it.each(all.map((r) => [r.id, r]))('%s asks for a platform permission that exists in the contract and belongs to erp.hostel', (_n, r) => {
    const route = r as (typeof all)[number];
    expect(route.req).toBeDefined();
    const entry = PERMISSION_MODULES[route.req!.key];
    expect(entry).toBeDefined();
    expect(entry.module).toBe('erp.hostel');
  });

  it('adding a block or a resident can name a branch; every other route is filtered by branch, never tenant-level by accident', () => {
    const creates = ['BlocksController.create', 'ResidentsController.create'].map((id) => all.find((r) => r.id === id)!);
    for (const r of creates) expect(r.req).toMatchObject({ branchFrom: { body: 'branch_id' }, anyBranch: true });
    for (const r of all.filter((x) => !creates.includes(x) && !(SETUP.includes(x.controller) && x.method !== 0))) {
      expect(r.req!.anyBranch).toBe(true);
      expect(r.req!.scope).toBe('branch');
    }
  });

  it('fee plan and mess menu set-up is read with the view key of any branch and changed only with a whole-institute grant', () => {
    for (const r of all.filter((x) => SETUP.includes(x.controller))) {
      if (r.method === 0) expect(r.req).toMatchObject({ key: 'erp.hostel.config.view', scope: 'branch', anyBranch: true });
      else expect(r.req).toMatchObject({ key: 'erp.hostel.config.manage', scope: 'all' });
    }
  });

  it('reading is never behind a manage/record key, and changing is never behind a view key', () => {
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
