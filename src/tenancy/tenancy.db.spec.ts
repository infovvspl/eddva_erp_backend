import { CanActivate, Controller, ExecutionContext, Get, INestApplication, Injectable, UnauthorizedException, UseGuards, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { describeDatabase } from './cli-safety';
import { analyse, backfillMissing, discoverInstituteColumns, Db } from './institute-coverage';
import { TenancyModule } from './tenancy.module';

/**
 * Against a REAL local PostgreSQL. OFF unless ERP_TEST_DATABASE_URL is set, and it refuses anything that is not a local
 * database whose name ends in _test (it empties the registry tables and the few data tables it writes to). Prepare with:
 *   createdb erp_wp3a_test ; DATABASE_URL=<url> npx prisma migrate deploy
 *   ERP_TEST_DATABASE_URL=<url> npx jest src/tenancy/tenancy.db.spec.ts
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(180_000);
const exec = promisify(execFile);

/** Stands in for a module auth island's guard: sets request.admissionUser from a header, as a verified token would. */
@Injectable()
class FakeAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    if (req.headers['x-test-institute'] === undefined) throw new UnauthorizedException();
    req.admissionUser = { instituteId: req.headers['x-test-institute'] };
    return true;
  }
}

@Controller('t')
class DemoController {
  @Get('private')
  @UseGuards(FakeAuthGuard)
  priv() {
    return { ok: true };
  }

  @Get('open')
  open() {
    return { ok: true };
  }
}

suite('tenancy against a real PostgreSQL', () => {
  const KEY = 'a-service-key-of-24-chars-or-more';
  const T = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let prisma: PrismaClient;
  let db: Db;

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) {
      throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL database whose name ends in _test (got ${target.host}/${target.database})`);
    }
    prisma = new PrismaClient({ datasourceUrl: url });
    db = prisma as unknown as Db;
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE erp_branches, erp_tenants, front_office_departments, admission_programs, roles, institute_document_formats RESTART IDENTITY CASCADE');
  });

  const seedData = async () => {
    await prisma.$executeRawUnsafe(`INSERT INTO front_office_departments (name, institute_id, updated_at) VALUES ('Reception', 'school-a', now()), ('Front desk', 'school-b', now()), ('Orphan', NULL, now())`);
    await prisma.$executeRawUnsafe(`INSERT INTO admission_programs (institute_id, name, level, updated_at) VALUES ('school-a', 'Grade 1', 'PRIMARY', now()), ('school-c', 'Grade 2', 'PRIMARY', now())`);
    await prisma.$executeRawUnsafe(`INSERT INTO roles (id, "instituteId", "roleName", "updatedAt") VALUES (gen_random_uuid()::text, 'school-b', 'Teacher', now())`);
  };

  describe('the migrations', () => {
    it('created erp_tenants and erp_branches with the unique indexes and the foreign key', async () => {
      const idx = await prisma.$queryRawUnsafe<{ indexname: string }[]>(`SELECT indexname FROM pg_indexes WHERE tablename IN ('erp_tenants','erp_branches') ORDER BY 1`);
      expect(idx.map((i) => i.indexname)).toEqual(
        expect.arrayContaining(['erp_tenants_institute_id_key', 'erp_tenants_platform_tenant_id_key', 'erp_tenants_slug_key', 'erp_branches_platform_branch_id_key', 'erp_branches_tenant_id_code_key']),
      );
      const fk = await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int n FROM information_schema.table_constraints WHERE table_name='erp_branches' AND constraint_type='FOREIGN KEY'`);
      expect(fk[0].n).toBe(1);
    });

    it('added a nullable branch_id and an (institute_id, branch_id) index to exactly the 27 Front Office / Admission tables, the 2 student-fee tables, staff_members, the 4 transport tables (vehicle, route, driver, passenger) and 3 hostel tables (block, resident, complaint) (37 in all)', async () => {
      const cols = await prisma.$queryRawUnsafe<{ table_name: string; is_nullable: string; data_type: string }[]>(
        `SELECT table_name, is_nullable, data_type FROM information_schema.columns WHERE table_schema=current_schema() AND column_name='branch_id' ORDER BY 1`,
      );
      expect(cols).toHaveLength(37);
      expect(cols.every((c) => c.is_nullable === 'YES' && c.data_type === 'text')).toBe(true);
      const MODULE_TABLES = ['fee_students', 'fee_payments_classwise', 'staff_members', 'transport_vehicles', 'transport_routes', 'transport_drivers', 'transport_passengers', 'hostel_blocks', 'hostel_residents', 'hostel_complaints']; // branch-wise Fees, Staff / HR, Transport, Hostel
      expect(cols.filter((c) => /^(front_office|admission)_/.test(c.table_name))).toHaveLength(27);
      expect(cols.filter((c) => !/^(front_office|admission)_/.test(c.table_name)).map((c) => c.table_name).sort()).toEqual([...MODULE_TABLES].sort());
      const idx = await prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int n FROM pg_indexes WHERE schemaname=current_schema() AND indexdef LIKE '%(institute_id, branch_id)%'`,
      );
      expect(idx[0].n).toBe(37);
    });

    it('existing rows are untouched: a row inserted the old way has branch_id NULL', async () => {
      await seedData();
      const r = await prisma.$queryRawUnsafe<{ branch_id: string | null }[]>(`SELECT branch_id FROM front_office_departments`);
      expect(r.every((x) => x.branch_id === null)).toBe(true);
    });
  });

  describe('coverage logic against the real schema', () => {
    it('discovers every institute column of the real database (190), in both spellings, and not its own tables', async () => {
      const cols = await discoverInstituteColumns(db);
      expect(cols.length).toBe(190);
      expect(cols.some((c) => c.column === 'instituteId')).toBe(true);
      expect(cols.some((c) => c.column === 'institute_id')).toBe(true);
      expect(cols.map((c) => c.table)).not.toContain('erp_tenants');
    });

    it('finds the institutes in the data, backfills them once, and a second run adds nothing', async () => {
      await seedData();
      const before = await analyse(db, null);
      expect(before.coverage.missing).toEqual(['school-a', 'school-b', 'school-c']);
      expect(await backfillMissing(db, before.coverage.missing)).toBe(3);
      const rows = await prisma.erpTenant.findMany({ orderBy: { institute_id: 'asc' } });
      expect(rows.map((r) => [r.institute_id, r.source, r.edition, r.status, r.platform_tenant_id])).toEqual([
        ['school-a', 'BACKFILL', 'SCHOOL', 'ACTIVE', null],
        ['school-b', 'BACKFILL', 'SCHOOL', 'ACTIVE', null],
        ['school-c', 'BACKFILL', 'SCHOOL', 'ACTIVE', null],
      ]);
      const after = await analyse(db, null);
      expect(after.coverage.missing).toEqual([]);
      expect(await backfillMissing(db, after.coverage.missing)).toBe(0);
    });
  });

  describe('the scripts, as real processes', () => {
    const run = (script: string, args: string[], databaseUrl: string) =>
      exec('npx', ['ts-node', `prisma/backfill/${script}.ts`, ...args], { cwd: process.cwd(), shell: true, env: { ...process.env, DATABASE_URL: databaseUrl }, timeout: 150_000 }).then(
        (r) => ({ code: 0, out: r.stdout, err: r.stderr }),
        (e: { code?: number; stdout?: string; stderr?: string }) => ({ code: e.code ?? 1, out: e.stdout ?? '', err: e.stderr ?? '' }),
      );
    const count = async () => prisma.erpTenant.count();

    it('verify exits 1 while institutes are missing, and prints the host first', async () => {
      await seedData();
      const r = await run('erp-tenants-verify', [], url!);
      expect(r.code).toBe(1);
      expect(r.out.split('\n')[0]).toMatch(/^Database: 127\.0\.0\.1:\d+\/\w+_test {2}\[local\]/);
      expect(r.out).toContain('MISSING from the registry (would be refused by enforce): 3');
      expect(r.out).toContain('NOT OK');
    });

    it('the backfill is a DRY RUN by default: it says what it would add and writes nothing', async () => {
      await seedData();
      const r = await run('erp-tenants-backfill', [], url!);
      expect(r.code).toBe(0);
      expect(r.out).toContain('Mode: DRY RUN');
      expect(r.out).toContain('would add 3 institute(s)');
      expect(await count()).toBe(0);
    });

    it('--apply adds them, the second --apply says there is nothing to do, and verify then exits 0', async () => {
      await seedData();
      const first = await run('erp-tenants-backfill', ['--apply'], url!);
      expect(first.code).toBe(0);
      expect(first.out).toContain('Mode: APPLY');
      expect(first.out).toContain('Added 3 institute(s).');
      expect(await count()).toBe(3);
      const second = await run('erp-tenants-backfill', ['--apply'], url!);
      expect(second.code).toBe(0);
      expect(second.out).toContain('Nothing to do');
      expect(await count()).toBe(3);
      const verify = await run('erp-tenants-verify', [], url!);
      expect(verify.code).toBe(0);
      expect(verify.out).toContain('OK: every institute in the data is in the registry.');
    });

    it('verify with an LMS list reports data the LMS does not know and LMS institutes not registered', async () => {
      await seedData();
      await run('erp-tenants-backfill', ['--apply'], url!);
      const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lms-')), 'institutes.txt');
      fs.writeFileSync(file, 'school-a\nschool-b\nschool-z\n');
      const r = await run('erp-tenants-verify', [`--lms-list=${file}`], url!);
      expect(r.out).toMatch(/NOT in the LMS list[^\n]*: 1\n\s+- school-c/);
      expect(r.out).toMatch(/in the LMS list but not in the registry[^\n]*: 1\n\s+- school-z/);
    });

    it.each([
      ['erp-tenants-backfill', ['--apply']],
      ['erp-tenants-backfill', []],
      ['erp-tenants-verify', []],
    ])('%s %j refuses a database that is not local (exit 2), prints the host, and never connects', async (script, args) => {
      const r = await run(script, args, 'postgresql://user:topsecret@db.abc.ap-south-1.rds.amazonaws.com:5432/erp_db');
      expect(r.code).toBe(2);
      expect(r.out.split('\n')[0]).toBe('Database: db.abc.ap-south-1.rds.amazonaws.com:5432/erp_db  <-- NOT LOCAL');
      expect(r.err).toContain('--confirm=erp_db');
      expect(r.out + r.err).not.toContain('topsecret');
      expect(r.out).not.toContain('Registry coverage');
    });

    it('refuses a remote database with the wrong --confirm', async () => {
      const r = await run('erp-tenants-backfill', ['--apply', '--confirm=erp_demo'], 'postgresql://user:pw@db.abc.rds.amazonaws.com:5432/erp_db');
      expect(r.code).toBe(2);
    });

    it('the backfill refuses an unknown option instead of guessing', async () => {
      const r = await run('erp-tenants-backfill', ['--aply'], url!);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/unknown option/);
      expect(await count()).toBe(0);
    });

    it('verify refuses --apply (it only reads)', async () => {
      const r = await run('erp-tenants-verify', ['--apply'], url!);
      expect(r.code).toBe(2);
    });
  });

  describe('the endpoint and the tenant check, over HTTP, on the real database', () => {
    let app: INestApplication | undefined;
    const saved = { ...process.env };
    afterEach(async () => {
      await app?.close();
      app = undefined;
      process.env = { ...saved };
    });

    async function boot(env: Record<string, string>) {
      process.env.DATABASE_URL = url!;
      Object.assign(process.env, env);
      const moduleRef = await Test.createTestingModule({ imports: [PrismaModule, TenancyModule], controllers: [DemoController] }).compile();
      app = moduleRef.createNestApplication();
      app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false, transformOptions: { enableImplicitConversion: true } }));
      await app.init();
      return app;
    }
    const sync = { ERP_PLATFORM_SYNC: 'true', PLATFORM_SERVICE_KEY: KEY };
    const register = (a: INestApplication, over: object = {}) =>
      request(a.getHttpServer()).post('/internal/platform/tenants').set('x-service-key', KEY).send({
        platformTenantId: T(1), instituteId: 'edunet', slug: 'edunet', name: 'EduNet', edition: 'COACHING', status: 'TRIAL',
        branches: [{ platformBranchId: T(11), name: 'Main branch', code: 'MAIN' }], ...over,
      });
    const asInstitute = (a: INestApplication, id: string) => request(a.getHttpServer()).get('/t/private').set('x-test-institute', id);

    it('registers a tenant with branches in the real tables, and the same call again changes nothing', async () => {
      const a = await boot(sync);
      const first = await register(a);
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ created: true, changed: true });
      const again = await register(a);
      expect(again.body).toMatchObject({ created: false, changed: false });
      expect(await prisma.erpTenant.count()).toBe(1);
      expect(await prisma.erpBranch.count()).toBe(1);
      const t = await prisma.erpTenant.findFirstOrThrow();
      expect(t).toMatchObject({ institute_id: 'edunet', platform_tenant_id: T(1), source: 'PLATFORM', status: 'TRIAL' });
    });

    it('six simultaneous identical calls leave exactly one tenant and one branch (the unique indexes decide), none is a 500', async () => {
      const a = await boot(sync);
      const results = await Promise.all(Array.from({ length: 6 }, () => register(a)));
      expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
      expect(results.some((r) => r.status === 200)).toBe(true);
      expect(await prisma.erpTenant.count()).toBe(1);
      expect(await prisma.erpBranch.count()).toBe(1);
      expect((await register(a)).status).toBe(200); // and a later call is simply idempotent
    });

    it('B10: a new institute with a code gets its document prefixes in the real table; GSTIN stored; a repeat adds none', async () => {
      const a = await boot(sync);
      const first = await register(a, { instituteId: 'tc2', slug: 'test-coaching-two', code: 'TC2', gstin: '21ABCDE1234F1Z5' });
      expect(first.status).toBe(200);
      expect(first.body.documentPrefixes).toContain('SP_SALES_INVOICE');
      const rows = await prisma.$queryRaw<{ series: string; prefix: string; width: number }[]>`SELECT series, prefix, width FROM institute_document_formats WHERE institute_id = 'tc2' ORDER BY series`;
      expect(rows.find((r) => r.series === 'SP_SALES_INVOICE')).toMatchObject({ prefix: 'TC2', width: 4 });
      expect(await prisma.erpTenant.findFirstOrThrow()).toMatchObject({ code: 'TC2', gstin: '21ABCDE1234F1Z5' });
      const again = await register(a, { instituteId: 'tc2', slug: 'test-coaching-two', code: 'TC2', gstin: '21ABCDE1234F1Z5' });
      expect(again.body).toMatchObject({ created: false, changed: false });
      const after = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM institute_document_formats`;
      expect(Number(after[0].n)).toBe(rows.length);
    });

    it('links a backfilled school instead of creating a second tenant', async () => {
      await prisma.erpTenant.create({ data: { institute_id: 'edunet', name: 'edunet', source: 'BACKFILL' } });
      const a = await boot(sync);
      const r = await register(a);
      expect(r.body).toMatchObject({ created: false, changed: true, tenant: { platformTenantId: T(1) } });
      expect(await prisma.erpTenant.count()).toBe(1);
    });

    it('a closed branch never reopens, in the database too', async () => {
      const a = await boot(sync);
      await register(a, { branches: [{ platformBranchId: T(11), name: 'Main branch', code: 'MAIN', status: 'CLOSED' }] });
      const reopen = await register(a, { branches: [{ platformBranchId: T(11), name: 'Main branch', code: 'MAIN', status: 'ACTIVE' }] });
      expect(reopen.status).toBe(409);
      expect((await prisma.erpBranch.findFirstOrThrow()).status).toBe('CLOSED');
    });

    it('the endpoint is 404 with ERP_PLATFORM_SYNC off', async () => {
      const a = await boot({});
      expect((await register(a)).status).toBe(404);
      expect(await prisma.erpTenant.count()).toBe(0);
    });

    describe('the tenant check', () => {
      it('OFF (default): nothing is refused and the registry is never read', async () => {
        const a = await boot({});
        const spy = jest.spyOn(a.get(PrismaService).erpTenant, 'findUnique');
        expect((await asInstitute(a, 'nobody')).status).toBe(200);
        expect(spy).not.toHaveBeenCalled();
      });

      it('LOG: never refuses, even an unregistered institute', async () => {
        const a = await boot({ ERP_TENANT_CHECK: 'log' });
        expect((await asInstitute(a, 'nobody')).status).toBe(200);
      });

      it('ENFORCE: an unregistered institute is 403, a registered ACTIVE or TRIAL one passes, SUSPENDED is 403', async () => {
        const a = await boot({ ERP_TENANT_CHECK: 'enforce', ...sync });
        const denied = await asInstitute(a, 'edunet');
        expect(denied.status).toBe(403);
        expect(JSON.stringify(denied.body)).toContain('not registered');

        await register(a); // TRIAL; the in-process cache of "edunet" is dropped by the endpoint
        expect((await asInstitute(a, 'edunet')).status).toBe(200);

        await register(a, { status: 'ACTIVE' });
        expect((await asInstitute(a, 'edunet')).status).toBe(200);

        await register(a, { status: 'SUSPENDED' });
        const suspended = await asInstitute(a, 'edunet');
        expect(suspended.status).toBe(403);
        expect(JSON.stringify(suspended.body)).toContain('suspended');
      });

      it('ENFORCE: a route with no authenticated user is never refused', async () => {
        const a = await boot({ ERP_TENANT_CHECK: 'enforce' });
        expect((await request(a.getHttpServer()).get('/t/open')).status).toBe(200);
        expect((await request(a.getHttpServer()).get('/t/private')).status).toBe(401); // the guard answers, not the check
      });

      it('ENFORCE fails closed: when the registry cannot be read and nothing is cached the answer is 503', async () => {
        const a = await boot({ ERP_TENANT_CHECK: 'enforce' });
        jest.spyOn(a.get(PrismaService).erpTenant, 'findUnique').mockRejectedValue(new Error('connection lost'));
        expect((await asInstitute(a, 'edunet')).status).toBe(503);
      });

      it('an institute registered by the backfill passes under ENFORCE (the dev path: backfill, then enforce)', async () => {
        await seedData();
        await backfillMissing(db, (await analyse(db, null)).coverage.missing);
        const a = await boot({ ERP_TENANT_CHECK: 'enforce' });
        expect((await asInstitute(a, 'school-a')).status).toBe(200);
        expect((await asInstitute(a, 'school-c')).status).toBe(200);
        expect((await asInstitute(a, 'school-z')).status).toBe(403);
      });
    });
  });
});
