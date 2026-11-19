import {
  INestApplication,
  Logger,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { PrismaService } from '../../prisma/prisma.service';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter';
import { TransformInterceptor } from '../../common/interceptors/transform.interceptor';
import { TransportAuditService } from '../common/transport-audit.service';
import { TrackingIngestController } from './tracking-ingest.controller';
import { TrackingService } from './tracking.service';
import { TrackingIngestAuthService } from './ingest-auth/tracking-ingest-auth.service';
import { IngestRateLimiter } from './ingest-auth/ingest-rate-limiter';

/**
 * POST /api/transport/tracking/ingest/:vehicleId against a REAL PostgreSQL, through the real HTTP stack (Nest + supertest).
 * Before this fix the endpoint took no credentials at all: anyone could write positions for any institute's vehicle.
 *
 * OFF unless ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL database whose name ends in _test (it empties the
 * transport vehicle, GPS device and location tables). Prepare with:
 *   createdb erp_tracking_test ; DATABASE_URL=<url> npx prisma migrate deploy
 *   ERP_TEST_DATABASE_URL=<url> npx jest --runInBand src/transport/tracking/tracking-ingest-auth.db.spec.ts
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const A = 'inst-track-a';
const B = 'inst-track-b';
const TABLES = [
  'transport_vehicle_location_logs',
  'transport_vehicle_gps_devices',
  'transport_vehicles',
];

function assertLocalTestDatabase(raw: string): void {
  const u = new URL(raw);
  const database = u.pathname.replace(/^\//, '');
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  if (!local || !database.endsWith('_test')) {
    throw new Error(
      `ERP_TEST_DATABASE_URL must be a LOCAL database whose name ends in _test (got ${u.hostname}/${database})`,
    );
  }
}

suite('GPS ingest needs a per-device key (real PostgreSQL, real HTTP)', () => {
  let prisma: PrismaClient;
  let app: INestApplication;
  let tracking: TrackingService;
  let limiter: IngestRateLimiter;
  let vehicleA: number;
  let vehicleB: number;
  let deviceA: number;
  let deviceB: number;
  let keyA: string;
  const env = { ...process.env };
  const ping = {
    latitude: 20.2961,
    longitude: 85.8245,
    speed_kmph: 32,
    heading: 90,
  };

  const post = (vehicleId: number, key?: string, ip = '203.0.113.10') => {
    const r = request(app.getHttpServer())
      .post(`/api/transport/tracking/ingest/${vehicleId}`)
      .set('X-Real-IP', ip)
      .set('X-Forwarded-For', `10.9.8.7, ${ip}`)
      .send(ping);
    return key === undefined ? r : r.set('X-Device-Key', key);
  };
  const pings = (vehicleId: number) =>
    prisma.transportLocationLog.count({ where: { vehicle_id: vehicleId } });

  beforeAll(async () => {
    assertLocalTestDatabase(url!);
    prisma = new PrismaClient({ datasourceUrl: url });
    const existing = new Set(
      (
        await prisma.$queryRawUnsafe<{ tablename: string }[]>(
          `SELECT tablename FROM pg_tables WHERE schemaname = current_schema()`,
        )
      ).map((r) => r.tablename),
    );
    const missing = TABLES.filter((t) => !existing.has(t));
    if (missing.length)
      throw new Error(
        `tables missing from the test database (run prisma migrate deploy): ${missing.join(', ')}`,
      );
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${TABLES.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
    );

    vehicleA = (
      await prisma.transportVehicle.create({
        data: { institute_id: A, registration_number: 'OD-02-A-1001' },
      })
    ).vehicle_id;
    vehicleB = (
      await prisma.transportVehicle.create({
        data: { institute_id: B, registration_number: 'OD-02-B-2002' },
      })
    ).vehicle_id;
    deviceA = (
      await prisma.transportGpsDevice.create({
        data: { vehicle_id: vehicleA, device_serial: 'GPS-A' },
      })
    ).device_id;
    deviceB = (
      await prisma.transportGpsDevice.create({
        data: { vehicle_id: vehicleB, device_serial: 'GPS-B' },
      })
    ).device_id;

    const moduleRef = await Test.createTestingModule({
      controllers: [TrackingIngestController],
      providers: [
        TrackingService,
        TrackingIngestAuthService,
        IngestRateLimiter,
        { provide: PrismaService, useValue: prisma },
        { provide: TransportAuditService, useValue: { log: jest.fn() } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: false,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.init();
    tracking = moduleRef.get(TrackingService);
    limiter = moduleRef.get(IngestRateLimiter);

    keyA = (await tracking.issueDeviceSecret(A, deviceA)).secret;
  });

  afterAll(async () => {
    process.env = env;
    await app?.close();
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${TABLES.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
    );
    await prisma.$disconnect();
  });

  beforeEach(() => {
    process.env = { ...env };
    delete process.env.TRACKING_INGEST_AUTH;
    delete process.env.TRACKING_INGEST_RATE_PER_MIN;
    limiter.reset();
    jest.restoreAllMocks();
  });

  it('the secret is shown once and stored only as a hash', async () => {
    expect(keyA).toMatch(new RegExp(`^gpsd_${deviceA}_[A-Za-z0-9_-]{43}$`));
    const row = await prisma.$queryRawUnsafe<
      { ingest_secret_hash: string; ingest_secret_issued_at: Date }[]
    >(
      `SELECT ingest_secret_hash, ingest_secret_issued_at FROM transport_vehicle_gps_devices WHERE device_id = ${deviceA}`,
    );
    expect(row[0].ingest_secret_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row[0].ingest_secret_hash).not.toContain(keyA.split('_')[2]);
    expect(row[0].ingest_secret_issued_at).toBeInstanceOf(Date);
  });

  it('enforce: no key, a wrong key, or the key of another vehicle → 401 and nothing written', async () => {
    process.env.TRACKING_INGEST_AUTH = 'enforce';
    const before = await pings(vehicleA);
    await post(vehicleA).expect(401);
    await post(vehicleA, `gpsd_${deviceA}_${'x'.repeat(43)}`).expect(401);
    await post(vehicleA, 'not-a-key').expect(401);
    expect(await pings(vehicleA)).toBe(before);
    const beforeB = await pings(vehicleB);
    await post(vehicleB, keyA).expect(401);
    expect(await pings(vehicleB)).toBe(beforeB);
  });

  it('enforce: the right key → 201 and the position is stored', async () => {
    process.env.TRACKING_INGEST_AUTH = 'enforce';
    const before = await pings(vehicleA);
    await post(vehicleA, keyA).expect(201);
    expect(await pings(vehicleA)).toBe(before + 1);
  });

  it('enforce: an unknown vehicle without a key gets 401, not 404 (vehicle ids cannot be probed)', async () => {
    process.env.TRACKING_INGEST_AUTH = 'enforce';
    await post(999999).expect(401);
  });

  it('enforce: a device that has no key yet cannot send', async () => {
    process.env.TRACKING_INGEST_AUTH = 'enforce';
    await post(vehicleB).expect(401);
  });

  it('log (the default): a ping without a valid key is still accepted, and a warning names the vehicle and the reason', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const before = await pings(vehicleB);
    await post(vehicleB).expect(201);
    await post(vehicleB, 'not-a-key').expect(201);
    expect(await pings(vehicleB)).toBe(before + 2);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(
      lines.some(
        (l) => l.includes(`vehicle ${vehicleB}`) && l.includes('missing'),
      ),
    ).toBe(true);
    expect(
      lines.some(
        (l) => l.includes(`vehicle ${vehicleB}`) && l.includes('invalid'),
      ),
    ).toBe(true);
    expect(lines.every((l) => !l.includes('not-a-key'))).toBe(true); // never log what was sent as a key
  });

  it('log: a valid key is accepted without a warning', async () => {
    process.env.TRACKING_INGEST_AUTH = 'log';
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await post(vehicleA, keyA).expect(201);
    expect(warn).not.toHaveBeenCalled();
  });

  it('off: behaves exactly as before (no key needed, no warning)', async () => {
    process.env.TRACKING_INGEST_AUTH = 'off';
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    await post(vehicleB).expect(201);
    expect(warn).not.toHaveBeenCalled();
  });

  it('rotating the key: the old one stops at once, the new one works', async () => {
    process.env.TRACKING_INGEST_AUTH = 'enforce';
    const { secret: newKey } = await tracking.issueDeviceSecret(A, deviceA);
    await post(vehicleA, keyA).expect(401);
    await post(vehicleA, newKey).expect(201);
    keyA = newKey;
  });

  it('a key can only be issued for a device of the caller institute', async () => {
    await expect(tracking.issueDeviceSecret(A, deviceB)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(tracking.issueDeviceSecret(B, deviceA)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('the device list never returns the hash, only whether a key exists', async () => {
    const devices = await tracking.getDevices(A, vehicleA);
    expect(devices).toHaveLength(1);
    expect(devices[0]).not.toHaveProperty('ingest_secret_hash');
    expect(devices[0]).toMatchObject({
      device_id: deviceA,
      has_ingest_secret: true,
    });
    expect((await tracking.getDevices(B, vehicleB))[0]).toMatchObject({
      device_id: deviceB,
      has_ingest_secret: false,
    });
  });

  it('rate limit: per vehicle and client address, 429 with Retry-After once the minute budget is used', async () => {
    process.env.TRACKING_INGEST_AUTH = 'enforce';
    process.env.TRACKING_INGEST_RATE_PER_MIN = '3';
    for (let i = 0; i < 3; i++)
      await post(vehicleA, keyA, '198.51.100.7').expect(201);
    const blocked = await post(vehicleA, keyA, '198.51.100.7').expect(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    await post(vehicleA, keyA, '198.51.100.8').expect(201); // another address is not affected
  });
});
