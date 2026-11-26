import 'reflect-metadata';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { PERMISSION_MODULES } from '../platform-auth/contract/permission-modules';
import { PLATFORM_PERMISSION_METADATA } from '../platform-auth/require-platform-permission';
import { TransportAuthController } from './auth/transport-auth.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { DriversController } from './drivers/drivers.controller';
import { FeesController } from './fees/fees.controller';
import { PassengersController } from './passengers/passengers.controller';
import { TransportDynamicRolesController } from './roles-permissions/transport-dynamic-roles.controller';
import { TransportPermissionsRegistryController } from './roles-permissions/transport-permissions-registry.controller';
import { RoutesController } from './routes/routes.controller';
import { TrackingIngestController } from './tracking/tracking-ingest.controller';
import { TrackingController } from './tracking/tracking.controller';
import { VehiclesController } from './vehicles/vehicles.controller';

/**
 * Transport: the routes that accept a platform token each ask for a platform permission of module erp.transport, so a branch-scoped
 * platform user can never reach one by accident. Vehicles, routes, drivers, passengers, GPS data, fees and the dashboard are filtered by
 * branch; the fee plans are institute-wide set-up (read by any branch, changed only with a whole-institute grant). Sign-in, roles and
 * permissions, and the device ping endpoint (called by GPS units, not people) stay as they were.
 */
const WIRED = [VehiclesController, DriversController, RoutesController, PassengersController, FeesController, TrackingController, DashboardController];
const LEGACY_ONLY = [TransportAuthController, TransportDynamicRolesController, TransportPermissionsRegistryController, TrackingIngestController];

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

describe('Transport routes and platform permissions', () => {
  it('there are routes to check (the controllers were found)', () => expect(all.length).toBeGreaterThanOrEqual(40));

  it.each(all.map((r) => [r.id, r]))('%s asks for a platform permission that exists in the contract and belongs to erp.transport', (_n, r) => {
    const route = r as (typeof all)[number];
    expect(route.req).toBeDefined();
    const entry = PERMISSION_MODULES[route.req!.key];
    expect(entry).toBeDefined();
    expect(entry.module).toBe('erp.transport');
  });

  it('adding a vehicle, route, driver or passenger can name a branch; every other route is filtered by branch, never tenant-level by accident', () => {
    const creates = ['VehiclesController.create', 'RoutesController.create', 'DriversController.create', 'PassengersController.create'].map((id) => all.find((r) => r.id === id)!);
    for (const r of creates) expect(r.req).toMatchObject({ branchFrom: { body: 'branch_id' }, anyBranch: true });
    const feePlanWrite = all.find((r) => r.id === 'FeesController.createFeePlan')!;
    expect(feePlanWrite.req).toMatchObject({ key: 'erp.transport.config.manage', scope: 'all' });
    for (const r of all.filter((x) => !creates.includes(x) && x !== feePlanWrite)) {
      expect(r.req!.anyBranch).toBe(true);
      expect(r.req!.scope).toBe('branch');
    }
  });

  it('reading is never behind a manage/record key, and changing is never behind a view key', () => {
    for (const r of all) {
      const action = r.req!.key.split('.').pop();
      if (r.method === 0) expect(['view']).toContain(action); // GET
      else expect(['view']).not.toContain(action);
    }
  });

  it('the routes left as they were carry no platform permission (a platform token cannot reach them by accident)', () => {
    for (const r of routesOf(LEGACY_ONLY as never)) expect(r.req).toBeUndefined();
  });
});
