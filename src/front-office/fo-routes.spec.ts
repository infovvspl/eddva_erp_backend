import 'reflect-metadata';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { PERMISSION_MODULES } from '../platform-auth/contract/permission-modules';
import { PLATFORM_PERMISSION_METADATA } from '../platform-auth/require-platform-permission';
import { AppointmentsController } from './appointments/appointments.controller';
import { AttachmentsController } from './attachments/attachments.controller';
import { FrontOfficeAuthController } from './auth/front-office-auth.controller';
import { ComplaintsController } from './complaints/complaints.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { DepartmentsController } from './departments/departments.controller';
import { EmployeesController } from './employees/employees.controller';
import { EnquiriesController } from './enquiries/enquiries.controller';
import { KioskController } from './kiosk/kiosk.controller';
import { FrontOfficeNotificationsController } from './notifications/front-office-notifications.controller';
import { FrontOfficeDynamicRolesController } from './roles-permissions/front-office-dynamic-roles.controller';
import { FrontOfficePermissionsRegistryController } from './roles-permissions/front-office-permissions-registry.controller';
import { VisitorLogsController } from './visitors/visitor-logs.controller';
import { VisitorsController } from './visitors/visitors.controller';

/**
 * Front Office, first slice (visitors, visits, people to meet, departments): the routes that accept a platform token each ask for
 * a platform permission of module erp.front_office, so a branch-scoped platform user can never reach one by accident. Routes that
 * are not filtered by branch yet (visitor audit trail, a person's appointments and availability) carry no key: the platform guard
 * answers 403 for them. The rest of the module (appointments, enquiries, complaints, attachments, dashboard, notifications, roles,
 * kiosk, login) stays on the module login only until its own slice moves.
 */
const WIRED = [VisitorsController, VisitorLogsController, EmployeesController, DepartmentsController];
const LEGACY_ONLY = [AppointmentsController, AttachmentsController, ComplaintsController, DashboardController, EnquiriesController, KioskController, FrontOfficeNotificationsController, FrontOfficeDynamicRolesController, FrontOfficePermissionsRegistryController, FrontOfficeAuthController];
/** Routes in a wired controller that are deliberately not open to platform tokens yet (no branch filter on them). */
const NOT_YET = ['VisitorsController.getAudit', 'EmployeesController.updateAvailabilitySlot', 'EmployeesController.deleteAvailabilitySlot', 'EmployeesController.findAvailable', 'EmployeesController.getAppointments', 'EmployeesController.getAvailability', 'EmployeesController.createAvailability'];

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
const open = all.filter((r) => !NOT_YET.includes(r.id));

describe('Front Office routes and platform permissions (visitors, visits, people to meet, departments)', () => {
  it('there are routes to check (the controllers were found)', () => expect(all.length).toBeGreaterThanOrEqual(18));

  it.each(open.map((r) => [r.id, r]))('%s asks for a platform permission that exists in the contract and belongs to erp.front_office', (_n, r) => {
    const route = r as (typeof all)[number];
    expect(route.req).toBeDefined();
    const entry = PERMISSION_MODULES[route.req!.key];
    expect(entry).toBeDefined();
    expect(entry.module).toBe('erp.front_office');
  });

  it('the routes not filtered by branch yet carry no platform key (so a platform token is refused there), and the list is exactly what is written above', () => {
    const noKey = all.filter((r) => r.req === undefined).map((r) => r.id).sort();
    expect(noKey).toEqual([...NOT_YET].sort());
  });

  it('department set-up that CHANGES something needs the institute-wide config key; reading departments needs the view key of the people to meet', () => {
    for (const r of all.filter((x) => x.controller === 'DepartmentsController')) {
      if (r.method === 0) expect(r.req).toMatchObject({ key: 'erp.front_office.employee.view', scope: 'branch', anyBranch: true });
      else expect(r.req).toMatchObject({ key: 'erp.front_office.config.manage', scope: 'all' });
    }
  });

  it('adding a visitor, a person to meet or a visit can name a branch; every read and edit is filtered by branch, never tenant-level by accident', () => {
    const creates = ['VisitorsController.create', 'VisitorLogsController.checkIn', 'EmployeesController.create'].map((id) => open.find((r) => r.id === id)!);
    for (const r of creates) expect(r.req).toMatchObject({ branchFrom: { body: 'branch_id' }, anyBranch: true });
    for (const r of open.filter((x) => x.controller !== 'DepartmentsController' && !creates.includes(x))) {
      expect(r.req!.anyBranch).toBe(true);
      expect(r.req!.scope).toBe('branch');
    }
  });

  it("a visitor's ID proof has its own key, which the front desk template does not get (checked in the contract copy)", () => {
    expect(PERMISSION_MODULES['erp.front_office.visitor.view_sensitive']).toBeDefined();
  });

  it('the routes left on the module login only carry no platform permission (a platform token cannot reach them by accident)', () => {
    for (const r of routesOf(LEGACY_ONLY as never)) expect(r.req).toBeUndefined();
  });
});
