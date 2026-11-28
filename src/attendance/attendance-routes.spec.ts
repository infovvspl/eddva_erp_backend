import 'reflect-metadata';

// the reports reach the PDF service, which starts a browser library: not needed to read route metadata
jest.mock('puppeteer', () => ({}));

import { METHOD_METADATA } from '@nestjs/common/constants';
import { PERMISSION_MODULES } from '../platform-auth/contract/permission-modules';
import { PLATFORM_PERMISSION_METADATA } from '../platform-auth/require-platform-permission';
import { AttendanceAuthController } from './auth/attendance-auth.controller';
import { BiometricAdminController, BiometricIngestController } from './biometric/biometric.controller';
import { AttendanceDashboardController } from './dashboard/dashboard.controller';
import { AttendanceReportsController } from './reports/reports.controller';
import { AttendanceDynamicRolesController } from './roles-permissions/attendance-dynamic-roles.controller';
import { AttendancePermissionsRegistryController } from './roles-permissions/attendance-permissions-registry.controller';
import { EmployeesController, StudentsController } from './roster/roster.controller';
import { CalendarController, SettingsController } from './setup/settings.controller';
import { BranchesController, ClassesController, SubjectsController } from './setup/structure.controller';
import { ShiftsController, StaffAttendanceController } from './staff-attendance/staff-attendance.controller';
import { QrAttendanceController, StudentAttendanceController } from './student-attendance/student-attendance.controller';
import { CorrectionsController, LeavesController } from './workflow/workflow.controller';

/**
 * Attendance: the routes that accept a platform token each ask for a platform permission of module erp.attendance, so a branch-scoped
 * platform user can never reach one by accident. People, classes, devices and every register are filtered by branch; subjects, shift
 * definitions, settings, working days, holidays and the notification log are institute-wide (read by any branch, changed only with a
 * whole-institute grant). Sign-in, the module's own roles and permissions, creating/editing/deleting a module-login branch, and the device
 * endpoints (called by biometric machines, not people) stay as they were: on the platform, branches and roles are managed there.
 */
const WIRED = [
  StudentsController, EmployeesController, ClassesController, SubjectsController, SettingsController, CalendarController,
  StudentAttendanceController, QrAttendanceController, StaffAttendanceController, ShiftsController, LeavesController, CorrectionsController,
  BiometricAdminController, AttendanceReportsController, AttendanceDashboardController,
];
const LEGACY_ONLY = [AttendanceAuthController, AttendanceDynamicRolesController, AttendancePermissionsRegistryController, BiometricIngestController];
/** The branch list is open (a platform person picks one of their branches); making, renaming and deleting branches is not. */
const BRANCHES_OPEN = ['list'];

/** Institute-wide keys: they allow only the scope `all` or are shared set-up, so they are asked for at `all`. */
const WHOLE_INSTITUTE = new Set([
  'erp.attendance.subject.manage',
  'erp.attendance.shift.manage',
  'erp.attendance.settings.manage',
  'erp.attendance.notification.view',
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
          controller: c.name,
          handler: n,
          method: Reflect.getMetadata(METHOD_METADATA, fn) as number,
          req: Reflect.getMetadata(PLATFORM_PERMISSION_METADATA, fn) as Req | undefined,
        };
      }),
  );

const all = [...routesOf(WIRED as never), ...routesOf([BranchesController] as never).filter((r) => BRANCHES_OPEN.includes(r.handler))];

describe('Attendance routes and platform permissions', () => {
  it('there are routes to check (the controllers were found)', () => expect(all.length).toBeGreaterThanOrEqual(75));

  it.each(all.map((r) => [r.id, r]))('%s asks for a platform permission that exists in the contract and belongs to erp.attendance', (_n, r) => {
    const route = r as (typeof all)[number];
    expect(route.req).toBeDefined();
    const entry = PERMISSION_MODULES[route.req!.key];
    expect(entry).toBeDefined();
    expect(entry.module).toBe('erp.attendance');
    // the scope the route asks for is one the key allows
    expect(entry.scopes).toContain(route.req!.scope ?? 'own');
  });

  it('institute-wide changes need `all`; every other route is filtered by branch, never tenant-level by accident', () => {
    for (const r of all) {
      if (WHOLE_INSTITUTE.has(r.req!.key)) {
        expect(r.req).toMatchObject({ scope: 'all' });
      } else {
        expect(r.req!.anyBranch).toBe(true);
        expect(r.req!.scope).toBe('branch');
      }
    }
  });

  it('no route names a platform branch in the request: the branch of a new record is checked by the service (attendance branches mirror ERP branches)', () => {
    for (const r of all) expect(r.req!.branchFrom).toBeUndefined();
  });

  // Two reads are deliberately behind a stronger key: the list of marks waiting for approval (only approvers see it) and a student's
  // QR code (a credential: anyone holding it can check the student in).
  const STRONGER_READS: Record<string, string> = {
    'StudentAttendanceController.pending': 'approve',
    'StaffAttendanceController.pending': 'approve',
    'StudentsController.qr': 'manage',
  };

  it('reading is never behind a manage/mark key, and changing is never behind a view key', () => {
    for (const r of all) {
      const action = r.req!.key.split('.').pop();
      if (r.method === 0) expect([STRONGER_READS[r.id] ?? 'view', 'view']).toContain(action); // GET
      else expect(['view']).not.toContain(action);
    }
  });

  it('the routes left as they were carry no platform permission (a platform token cannot reach them by accident)', () => {
    for (const r of routesOf(LEGACY_ONLY as never)) expect(r.req).toBeUndefined();
    for (const r of routesOf([BranchesController] as never).filter((x) => !BRANCHES_OPEN.includes(x.handler))) expect(r.req).toBeUndefined();
  });

  it('every attendance key in the contract is used by at least one route (no key is promised and never enforced)', () => {
    const used = new Set(all.map((r) => r.req!.key));
    const unused = Object.keys(PERMISSION_MODULES).filter((k) => k.startsWith('erp.attendance.') && !used.has(k));
    expect(unused).toEqual([]);
  });
});
