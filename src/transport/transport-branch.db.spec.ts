import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { TrActor, platformTrActor } from './common/tr-actor';
import { DashboardService } from './dashboard/dashboard.service';
import { DriversService } from './drivers/drivers.service';
import { FeesService } from './fees/fees.service';
import { PassengersService } from './passengers/passengers.service';
import { RoutesService } from './routes/routes.service';
import { TrackingService } from './tracking/tracking.service';
import { VehiclesService } from './vehicles/vehicles.service';

/**
 * Branch-wise Transport against a REAL PostgreSQL. A vehicle, route, driver and passenger belong to one branch; stops, assignments, GPS
 * data, maintenance, subscriptions and payments follow them; things that are joined (a vehicle on a route, a passenger on a route, a
 * driver on a vehicle) must sit in the same branch; the dashboard counts only the caller's branches; fee plans stay institute-wide;
 * a closed branch is read-only; the module login is unchanged. OFF unless ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL
 * database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const INSTITUTE = 'inst-tr-1';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const ME = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';

suite('transport, branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let vehicles: VehiclesService;
  let routes: RoutesService;
  let drivers: DriversService;
  let passengers: PassengersService;
  let fees: FeesService;
  let tracking: TrackingService;
  let dashboard: DashboardService;
  let branchA = '';
  let branchB = '';
  const audit = { log: jest.fn(async () => undefined) };
  const autoPosting = { postTransportFeePayment: jest.fn(async () => undefined) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    vehicles = new VehiclesService(prisma as never, audit as never, gate);
    routes = new RoutesService(prisma as never, audit as never, gate);
    drivers = new DriversService(prisma as never, audit as never, gate);
    passengers = new PassengersService(prisma as never, audit as never, gate);
    fees = new FeesService(prisma as never, audit as never, autoPosting as never, gate);
    tracking = new TrackingService(prisma as never, audit as never, gate);
    dashboard = new DashboardService(prisma as never);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of ['transport_fee_payments', 'transport_passenger_fee_subscriptions', 'transport_fee_plans', 'transport_passenger_route_allocations', 'transport_passengers', 'transport_route_vehicle_assignments', 'transport_driver_vehicle_history', 'transport_driver_documents', 'transport_drivers', 'transport_route_stops', 'transport_routes', 'transport_geofence_alerts', 'transport_vehicle_maintenance', 'transport_vehicle_gps_devices', 'transport_vehicle_location_logs', 'transport_vehicles']) {
      await prisma.$executeRawUnsafe(`DELETE FROM ${t} WHERE ${t === 'transport_fee_payments' || t === 'transport_passenger_fee_subscriptions' || t === 'transport_passenger_route_allocations' || t === 'transport_route_vehicle_assignments' || t === 'transport_driver_vehicle_history' || t === 'transport_driver_documents' || t === 'transport_route_stops' || t === 'transport_geofence_alerts' || t === 'transport_vehicle_maintenance' || t === 'transport_vehicle_gps_devices' || t === 'transport_vehicle_location_logs' ? 'TRUE' : `institute_id = '${INSTITUTE}'`}`).catch(() => undefined);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id = '${INSTITUTE}')`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id = '${INSTITUTE}'`);
  }

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Tr Test', source: 'PLATFORM', edition: 'SCHOOL' } as never });
    branchA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    branchB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    audit.log.mockClear();
    autoPosting.postTransportFeePayment.mockClear();
  });

  const platformActor = (grants: Grant[], key: string): TrActor => {
    const branches = new Map([[PA, { id: branchA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: branchB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: ME, instituteId: INSTITUTE, tenantId: 't', platformTenantId: 'pt', edition: 'SCHOOL', mods: ['erp.transport'],
      grants, key, effectiveScope: 'all', branch: null, branches,
    };
    return platformTrActor({ platformAccess: token });
  };
  const K = 'erp.transport.vehicle.view';
  const KEYS = ['erp.transport.vehicle.view', 'erp.transport.vehicle.manage', 'erp.transport.route.view', 'erp.transport.route.manage', 'erp.transport.driver.view', 'erp.transport.driver.manage', 'erp.transport.passenger.view', 'erp.transport.passenger.manage', 'erp.transport.fee.view', 'erp.transport.fee.record', 'erp.transport.dashboard.view'];
  const grant = (b: string[], keys: string[], scope: 'branch' | 'all'): Grant => ({ b, p: keys.map((k) => `${k}:${scope}`) } as unknown as Grant);
  const OWNER = () => platformActor([grant(['*'], KEYS, 'all')], K);
  const HEAD_A = () => platformActor([grant([PA], KEYS, 'branch')], K);
  const HEAD_B = () => platformActor([grant([PB], KEYS, 'branch')], K);
  const LEGACY = { eddva_user_id: 'legacy-admin', institute_id: INSTITUTE, user_name: 'Admin', user_role: 'admin', is_institute_admin: true } as TrActor;

  const bus = (actor: TrActor, reg: string) => vehicles.create(INSTITUTE, { registration_number: reg } as never, actor.eddva_user_id, actor);
  const route = (actor: TrActor, name: string) => routes.create(INSTITUTE, { name, start_location: 'A', end_location: 'B' } as never, actor.eddva_user_id, actor);
  const driver = (actor: TrActor, name: string) => drivers.create(INSTITUTE, { name, phone: '9000000001', license_number: `L-${name}`, license_expiry: '2099-01-01' } as never, actor.eddva_user_id, actor);
  const rider = (actor: TrActor, name: string) => passengers.create(INSTITUTE, { name, type: 'student' } as never, actor.eddva_user_id, actor);

  it("vehicles, routes, drivers and passengers: filed in the caller's branch, listed and opened per branch; another branch's is 404 to open, change and delete", async () => {
    const va = await bus(HEAD_A(), 'OD-A-1');
    const vb = await bus(HEAD_B(), 'OD-B-1');
    const ra = await route(HEAD_A(), 'Route A');
    const rb = await route(HEAD_B(), 'Route B');
    const da = await driver(HEAD_A(), 'Dev');
    const db = await driver(HEAD_B(), 'Dan');
    const pa = await rider(HEAD_A(), 'Asha');
    const pb = await rider(HEAD_B(), 'Bina');
    expect([va.branch_id, ra.branch_id, da.branch_id, pa.branch_id]).toEqual([branchA, branchA, branchA, branchA]);
    expect([vb.branch_id, rb.branch_id, db.branch_id, pb.branch_id]).toEqual([branchB, branchB, branchB, branchB]);
    expect((await vehicles.findAll(INSTITUTE, undefined, HEAD_A())).map((v) => v.vehicle_id)).toEqual([va.vehicle_id]);
    expect((await vehicles.findAll(INSTITUTE, undefined, OWNER()))).toHaveLength(2);
    expect((await routes.findAll(INSTITUTE, undefined, HEAD_B())).map((r) => r.route_id)).toEqual([rb.route_id]);
    expect((await drivers.findAll(INSTITUTE, undefined, HEAD_A())).map((d) => d.driver_id)).toEqual([da.driver_id]);
    expect((await passengers.findAll(INSTITUTE, undefined, undefined, HEAD_B())).map((p) => p.passenger_id)).toEqual([pb.passenger_id]);
    await expect(vehicles.findOne(INSTITUTE, vb.vehicle_id, HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(vehicles.update(INSTITUTE, vb.vehicle_id, { capacity: 10 } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(vehicles.remove(INSTITUTE, vb.vehicle_id, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(routes.update(INSTITUTE, rb.route_id, { name: 'x' } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(routes.remove(INSTITUTE, rb.route_id, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(drivers.update(INSTITUTE, db.driver_id, { name: 'x' } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(passengers.update(INSTITUTE, pb.passenger_id, { name: 'x' } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    expect((await vehicles.update(INSTITUTE, va.vehicle_id, { capacity: 55 } as never, 'u', HEAD_A())).capacity).toBe(55);
  });

  it("stops, vehicle assignments, allocations and driver history follow their parent; the other branch's parent is 404", async () => {
    const ra = await route(HEAD_A(), 'Route A');
    const rb = await route(HEAD_B(), 'Route B');
    const va = await bus(HEAD_A(), 'OD-A-1');
    const da = await driver(HEAD_A(), 'Dev');
    const pa = await rider(HEAD_A(), 'Asha');
    await routes.addStop(INSTITUTE, ra.route_id, { stop_name: 'Stop 1', sequence_no: 1, latitude: 20, longitude: 85 } as never, 'u', HEAD_A());
    await expect(routes.addStop(INSTITUTE, rb.route_id, { stop_name: 'Stop', sequence_no: 1, latitude: 20, longitude: 85 } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(routes.getStops(INSTITUTE, rb.route_id, HEAD_A())).rejects.toMatchObject({ status: 404 });
    expect(await routes.getStops(INSTITUTE, ra.route_id, HEAD_A())).toHaveLength(1);
    const asg = await routes.assignVehicle(INSTITUTE, ra.route_id, va.vehicle_id, { driver_id: da.driver_id, effective_from: '2026-12-01' } as never, 'u', HEAD_A());
    expect(asg.route_id).toBe(ra.route_id);
    await expect(routes.getVehicleAssignments(INSTITUTE, rb.route_id, HEAD_A())).rejects.toMatchObject({ status: 404 });
    await passengers.allocateRoute(INSTITUTE, pa.passenger_id, ra.route_id, { effective_from: '2026-12-01' } as never, 'u', HEAD_A());
    await expect(passengers.allocateRoute(INSTITUTE, pa.passenger_id, rb.route_id, { effective_from: '2026-12-01' } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    await drivers.assignVehicle(INSTITUTE, da.driver_id, va.vehicle_id, { assigned_from: '2026-12-01' } as never, 'u', HEAD_A());
    expect(await drivers.getVehicleHistory(INSTITUTE, da.driver_id, HEAD_A())).toHaveLength(1);
    await expect(drivers.getDocuments(INSTITUTE, (await driver(HEAD_B(), 'Dan')).driver_id, HEAD_A())).rejects.toMatchObject({ status: 404 });
  });

  it("things that are joined must be in the same branch: the Owner cannot put branch B's vehicle on branch A's route (422)", async () => {
    const ra = await route(HEAD_A(), 'Route A');
    const vb = await bus(HEAD_B(), 'OD-B-1');
    const db = await driver(HEAD_B(), 'Dan');
    const pb = await rider(HEAD_B(), 'Bina');
    await expect(routes.assignVehicle(INSTITUTE, ra.route_id, vb.vehicle_id, { effective_from: '2026-12-01' } as never, 'u', OWNER())).rejects.toMatchObject({ response: expect.objectContaining({ error: 'BRANCH_MISMATCH' }) });
    await expect(routes.assignVehicle(INSTITUTE, ra.route_id, (await bus(HEAD_A(), 'OD-A-1')).vehicle_id, { driver_id: db.driver_id, effective_from: '2026-12-01' } as never, 'u', OWNER())).rejects.toMatchObject({ response: expect.objectContaining({ error: 'BRANCH_MISMATCH' }) });
    await expect(passengers.allocateRoute(INSTITUTE, pb.passenger_id, ra.route_id, { effective_from: '2026-12-01' } as never, 'u', OWNER())).rejects.toMatchObject({ response: expect.objectContaining({ error: 'BRANCH_MISMATCH' }) });
    await expect(drivers.assignVehicle(INSTITUTE, db.driver_id, (await bus(HEAD_A(), 'OD-A-2')).vehicle_id, { assigned_from: '2026-12-01' } as never, 'u', OWNER())).rejects.toMatchObject({ response: expect.objectContaining({ error: 'BRANCH_MISMATCH' }) });
    expect(await prisma.transportRouteVehicleAssignment.count()).toBe(0);
  });

  it("fees: the plan is institute-wide; a subscription and its payments follow the passenger's branch and are posted to the books in that branch; the other branch's passenger is 404", async () => {
    const plan = await fees.createFeePlan(INSTITUTE, { name: 'Flat', basis: 'flat', amount: 500, billing_cycle: 'monthly' } as never, 'owner');
    const pa = await rider(HEAD_A(), 'Asha');
    const pb = await rider(HEAD_B(), 'Bina');
    await expect(fees.createSubscription(INSTITUTE, pb.passenger_id, plan.fee_plan_id, { start_date: '2026-12-01' } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    const sub = await fees.createSubscription(INSTITUTE, pa.passenger_id, plan.fee_plan_id, { start_date: '2026-12-01' } as never, 'u', HEAD_A());
    const subB = await fees.createSubscription(INSTITUTE, pb.passenger_id, plan.fee_plan_id, { start_date: '2026-12-01' } as never, 'u', HEAD_B());
    await expect(fees.recordPayment(INSTITUTE, subB.subscription_id, { amount_paid: 500, payment_date: '2026-12-02', payment_mode: 'CASH' } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(fees.getPayments(INSTITUTE, subB.subscription_id, HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(fees.getPassengerSubscriptions(INSTITUTE, pb.passenger_id, HEAD_A())).rejects.toMatchObject({ status: 404 });
    await fees.recordPayment(INSTITUTE, sub.subscription_id, { amount_paid: 500, payment_date: '2026-12-02', payment_mode: 'CASH' } as never, 'u', HEAD_A());
    expect(autoPosting.postTransportFeePayment).toHaveBeenCalledWith(expect.objectContaining({ branchId: branchA }));
    expect(await fees.getPayments(INSTITUTE, sub.subscription_id, HEAD_A())).toHaveLength(1);
    expect(await fees.getPassengerSubscriptions(INSTITUTE, pa.passenger_id, OWNER())).toHaveLength(1);
    expect(await fees.getFeePlans(INSTITUTE)).toHaveLength(1);
  });

  it("GPS, alerts and maintenance follow the vehicle: the other branch's vehicle is 404 for every one; active alerts are per branch", async () => {
    const va = await bus(HEAD_A(), 'OD-A-1');
    const vb = await bus(HEAD_B(), 'OD-B-1');
    await expect(tracking.registerDevice(INSTITUTE, vb.vehicle_id, { device_serial: 'S1' } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(tracking.getDevices(INSTITUTE, vb.vehicle_id, HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(tracking.getLatestLocation(INSTITUTE, vb.vehicle_id, HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(tracking.getLocationHistory(INSTITUTE, vb.vehicle_id, new Date(0), new Date(), HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(tracking.addMaintenanceRecord(INSTITUTE, vb.vehicle_id, { service_date: '2026-12-01', service_type: 'oil', cost: 10 } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    await expect(tracking.getMaintenanceHistory(INSTITUTE, vb.vehicle_id, HEAD_A())).rejects.toMatchObject({ status: 404 });
    const alertA = await tracking.triggerAlert(INSTITUTE, va.vehicle_id, { alert_type: 'sos' } as never, 'u', HEAD_A());
    const alertB = await tracking.triggerAlert(INSTITUTE, vb.vehicle_id, { alert_type: 'sos' } as never, 'u', HEAD_B());
    expect((await tracking.getActiveAlerts(INSTITUTE, undefined, HEAD_A())).map((a) => a.alert_id)).toEqual([alertA.alert_id]);
    expect(await tracking.getActiveAlerts(INSTITUTE, undefined, OWNER())).toHaveLength(2);
    await expect(tracking.resolveAlert(INSTITUTE, alertB.alert_id, 'u', HEAD_A())).rejects.toMatchObject({ status: 404 });
    expect((await tracking.resolveAlert(INSTITUTE, alertA.alert_id, 'u', HEAD_A())).resolved).toBe(true);
    // the GPS unit's own ping is unchanged: it is addressed by the vehicle id alone
    expect((await tracking.ingestLocationPing(vb.vehicle_id, { latitude: 20, longitude: 85 } as never)).vehicle_id).toBe(vb.vehicle_id);
  });

  it('the dashboard counts only the caller\'s branches', async () => {
    await bus(HEAD_A(), 'OD-A-1');
    await bus(HEAD_A(), 'OD-A-2');
    await bus(HEAD_B(), 'OD-B-1');
    await route(HEAD_A(), 'Route A');
    await driver(HEAD_B(), 'Dan');
    await rider(HEAD_A(), 'Asha');
    const sum = (actor: TrActor) => dashboard.getSummary(INSTITUTE, undefined, undefined, actor);
    const a = await sum(HEAD_A());
    const b = await sum(HEAD_B());
    const o = await sum(OWNER());
    const l = await sum(LEGACY);
    expect([a.totals.vehicles, b.totals.vehicles, o.totals.vehicles, l.totals.vehicles]).toEqual([2, 1, 3, 3]);
    expect([a.totals.routes, b.totals.routes, o.totals.routes]).toEqual([1, 0, 1]);
    expect([a.totals.drivers, b.totals.drivers, o.totals.drivers]).toEqual([0, 1, 1]);
    expect([a.totals.passengers, b.totals.passengers, o.totals.passengers]).toEqual([1, 0, 1]);
  });

  it('a closed branch is read-only (422) and can still be read; the module login is unchanged', async () => {
    const va = await bus(HEAD_A(), 'OD-A-1');
    const ra = await route(HEAD_A(), 'Route A');
    await prisma.erpBranch.update({ where: { id: branchA }, data: { status: 'CLOSED' } });
    await expect(bus(HEAD_A(), 'OD-A-2')).rejects.toMatchObject({ status: 422 });
    await expect(vehicles.update(INSTITUTE, va.vehicle_id, { capacity: 1 } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 422 });
    await expect(routes.addStop(INSTITUTE, ra.route_id, { stop_name: 'S', sequence_no: 1, latitude: 1, longitude: 1 } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 422 });
    await expect(tracking.triggerAlert(INSTITUTE, va.vehicle_id, { alert_type: 'sos' } as never, 'u', HEAD_A())).rejects.toMatchObject({ status: 422 });
    expect((await vehicles.findOne(INSTITUTE, va.vehicle_id, HEAD_A())).vehicle_id).toBe(va.vehicle_id);
    const legacyBus = await bus(LEGACY, 'OD-L-1');
    expect(legacyBus.branch_id).toBeNull();
    expect(await vehicles.findAll(INSTITUTE, undefined, LEGACY)).toHaveLength(2);
    expect(await vehicles.findAll(INSTITUTE, undefined, HEAD_B())).toHaveLength(0); // a whole-institute vehicle is not branch B's
  });
});
