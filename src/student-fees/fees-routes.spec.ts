import 'reflect-metadata';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { PERMISSION_MODULES } from '../platform-auth/contract/permission-modules';
import { PLATFORM_PERMISSION_METADATA } from '../platform-auth/require-platform-permission';
import { FeeClassesController } from './classes/fee-classes.controller';
import { FeeStructuresController } from './fee-structures/fee-structures.controller';
import { FeePaymentsController } from './payments/fee-payments.controller';
import { FeeReportsController } from './reports/fee-reports.controller';
import { FeeStudentsController } from './students/fee-students.controller';

/**
 * Every Fees route (except the module login) asks for a platform permission, so a branch-scoped platform user can never reach one
 * by accident, and a route added later without one is caught here. Settings (classes, fee structures) need the institute-wide key.
 */
const CONTROLLERS = [FeeClassesController, FeeStructuresController, FeeStudentsController, FeePaymentsController, FeeReportsController];

type Req = { key: string; scope?: string; anyBranch?: boolean; branchFrom?: unknown };
const routes = CONTROLLERS.flatMap((c) =>
  Object.getOwnPropertyNames(c.prototype)
    .filter((n) => n !== 'constructor' && Reflect.getMetadata(METHOD_METADATA, c.prototype[n as keyof typeof c.prototype]) !== undefined)
    .map((n) => {
      const fn = c.prototype[n as keyof typeof c.prototype];
      return { controller: c.name, handler: n, method: Reflect.getMetadata(METHOD_METADATA, fn) as number, req: Reflect.getMetadata(PLATFORM_PERMISSION_METADATA, fn) as Req | undefined, path: Reflect.getMetadata(PATH_METADATA, fn) as string };
    }),
);

describe('Fees routes and platform permissions', () => {
  it('there are routes to check (the controllers were found)', () => expect(routes.length).toBeGreaterThanOrEqual(18));

  it.each(routes.map((r) => [`${r.controller}.${r.handler}`, r]))('%s asks for a platform permission that exists in the contract and belongs to erp.fees', (_n, r) => {
    const route = r as (typeof routes)[number];
    expect(route.req).toBeDefined();
    const entry = PERMISSION_MODULES[route.req!.key];
    expect(entry).toBeDefined();
    expect(entry.module).toBe('erp.fees');
  });

  it('settings (classes, fee structures) that CHANGE something need the institute-wide key; reads need the view key', () => {
    for (const r of routes.filter((x) => x.controller === 'FeeClassesController' || x.controller === 'FeeStructuresController')) {
      const isRead = r.method === 0; // RequestMethod.GET
      expect(r.req!.key).toBe(isRead ? 'erp.fees.student.view' : 'erp.fees.config.manage');
      if (!isRead) expect(r.req!.scope).toBe('all');
    }
  });

  it('creating a student can name a branch; recording a payment, listing and reports are filtered, never tenant-level by accident', () => {
    const create = routes.find((r) => r.controller === 'FeeStudentsController' && r.handler === 'create')!;
    expect(create.req).toMatchObject({ key: 'erp.fees.student.manage', branchFrom: { body: 'branch_id' }, anyBranch: true });
    for (const r of routes.filter((x) => x.controller === 'FeePaymentsController' || x.controller === 'FeeReportsController' || (x.controller === 'FeeStudentsController' && x.handler !== 'create'))) {
      expect(r.req!.anyBranch).toBe(true);
      expect(r.req!.scope).toBe('branch');
    }
  });
});
