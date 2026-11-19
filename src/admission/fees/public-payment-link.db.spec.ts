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
import { AdmissionLookupService } from '../common/admission-lookup.service';
import { AdmissionAuditService } from '../common/admission-audit.service';
import { PublicPaymentController } from './public-payment.controller';
import { AdmissionPaymentsService } from './admission-payments.service';
import { RazorpayService } from './razorpay.service';
import { PaymentLinkService } from './payment-link.service';
import type { AdmissionPlatformUser } from '../auth/admission-auth.service';

/**
 * The no-login parent payment page (api/admission/public/fees/:applicationId/...) against a REAL PostgreSQL, through the real
 * HTTP stack. Before this fix the only "secret" was the application number, and application ids and numbers both come from
 * counters shared by every institute, so anyone could walk through any institute's applicants (name + fee balance).
 *
 * OFF unless ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL database whose name ends in _test. Prepare with:
 *   createdb erp_paylink_test ; DATABASE_URL=<url> npx prisma migrate deploy
 *   ERP_TEST_DATABASE_URL=<url> npx jest --runInBand src/admission/fees/public-payment-link.db.spec.ts
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const A = 'inst-pay-a';
const B = 'inst-pay-b';
const TABLES = [
  'admission_payments',
  'admission_applications',
  'admission_fee_structures',
  'admission_applicants',
  'admission_programs',
  'admission_academic_sessions',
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

const actor = (inst: string): AdmissionPlatformUser => ({
  eddva_user_id: `staff-${inst}`,
  institute_id: inst,
  user_name: 'Staff',
  user_role: 'ADMISSION_STAFF',
  is_institute_admin: true,
});

suite(
  'parent payment link needs an unguessable token (real PostgreSQL, real HTTP)',
  () => {
    let prisma: PrismaClient;
    let app: INestApplication;
    let links: PaymentLinkService;
    const razorpay = {
      createOrder: jest.fn(),
      verifySignature: jest.fn(),
      fetchOrderAmount: jest.fn(),
    };
    const payments = { record: jest.fn() };
    const env = { ...process.env };
    const ids: Record<string, number> = {};

    const seedApplication = async (
      inst: string,
      key: string,
      number: string,
    ) => {
      const session = await prisma.admissionAcademicSession.create({
        data: {
          institute_id: inst,
          name: `2027-28 ${key}`,
          start_date: new Date('2027-04-01'),
          end_date: new Date('2028-03-31'),
        },
      });
      const program = await prisma.admissionProgram.create({
        data: { institute_id: inst, name: `Class 1 ${key}`, level: 'primary' },
      });
      const applicant = await prisma.admissionApplicant.create({
        data: { institute_id: inst, name: `Child ${key}`, phone: '9000000000' },
      });
      await prisma.admissionFeeStructure.create({
        data: {
          institute_id: inst,
          program_id: program.program_id,
          session_id: session.session_id,
          amount: 25000,
          due_date: new Date('2027-05-01'),
        },
      });
      const a = await prisma.admissionApplication.create({
        data: {
          institute_id: inst,
          applicant_id: applicant.applicant_id,
          session_id: session.session_id,
          program_id: program.program_id,
          application_number: number,
          application_date: new Date('2026-11-19'),
        },
      });
      ids[key] = a.application_id;
    };
    const summary = (id: number, q: Record<string, string>) =>
      request(app.getHttpServer())
        .get(`/api/admission/public/fees/${id}/summary`)
        .query(q);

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
      await seedApplication(A, 'a1', 'APP/2026-27/00041');
      await seedApplication(B, 'b1', 'APP/2026-27/00042'); // the next number of the shared counter, at ANOTHER institute
      await seedApplication(A, 'a2', 'APP/2026-27/00043');

      const moduleRef = await Test.createTestingModule({
        controllers: [PublicPaymentController],
        providers: [
          AdmissionLookupService,
          PaymentLinkService,
          { provide: PrismaService, useValue: prisma },
          { provide: AdmissionAuditService, useValue: { log: jest.fn() } },
          { provide: AdmissionPaymentsService, useValue: payments },
          { provide: RazorpayService, useValue: razorpay },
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
      links = moduleRef.get(PaymentLinkService);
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
      delete process.env.ADMISSION_PUBLIC_PAYMENT_AUTH;
      jest.clearAllMocks();
    });

    it('the old guessable pair (id + application number) no longer opens anything, by default', async () => {
      await summary(ids.a1, { application_number: 'APP/2026-27/00041' }).expect(
        404,
      );
      // the attack: the neighbouring id with the neighbouring number belongs to another institute
      await summary(ids.b1, { application_number: 'APP/2026-27/00042' }).expect(
        404,
      );
    });

    it('staff issue a link for their own application; the token is shown once and stored only as a hash', async () => {
      const link = await links.issue(actor(A), ids.a1);
      expect(link.path).toMatch(
        new RegExp(`^/admission/pay/${ids.a1}\\?t=[A-Za-z0-9_-]{43}$`),
      );
      const row = await prisma.$queryRawUnsafe<{ h: string; e: Date }[]>(
        `SELECT public_payment_token_hash AS h, public_payment_token_expires_at AS e FROM admission_applications WHERE application_id = ${ids.a1}`,
      );
      expect(row[0].h).toMatch(/^[0-9a-f]{64}$/);
      expect(row[0].e.getTime()).toBeGreaterThan(Date.now());
      const token = link.path.split('t=')[1];
      const res = await summary(ids.a1, { t: token }).expect(200);
      expect((res.body as { data: unknown }).data).toMatchObject({
        applicant_name: 'Child a1',
        application_number: 'APP/2026-27/00041',
        fee_structure_configured: true,
        is_paid: false,
      });
    });

    it('a link can only be issued for an application of the staff member institute', async () => {
      await expect(links.issue(actor(A), ids.b1)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('a wrong token, another application token, no token, or an expired token all get the same 404', async () => {
      const a1 = (await links.issue(actor(A), ids.a1)).path.split('t=')[1];
      await links.issue(actor(A), ids.a2);
      await summary(ids.a1, { t: 'x'.repeat(43) }).expect(404);
      await summary(ids.a2, { t: a1 }).expect(404);
      await summary(ids.a1, {}).expect(404);
      await prisma.$executeRawUnsafe(
        `UPDATE admission_applications SET public_payment_token_expires_at = now() - interval '1 minute' WHERE application_id = ${ids.a1}`,
      );
      await summary(ids.a1, { t: a1 }).expect(404);
    });

    it('issuing a new link stops the old one', async () => {
      const first = (await links.issue(actor(A), ids.a2)).path.split('t=')[1];
      const second = (await links.issue(actor(A), ids.a2)).path.split('t=')[1];
      await summary(ids.a2, { t: first }).expect(404);
      await summary(ids.a2, { t: second }).expect(200);
    });

    it('create-order and verify need the token too', async () => {
      const token = (await links.issue(actor(A), ids.a2)).path.split('t=')[1];
      razorpay.createOrder.mockResolvedValue({
        orderId: 'order_1',
        amount: 2500000,
        currency: 'INR',
        key: 'k',
      });
      await request(app.getHttpServer())
        .post(`/api/admission/public/fees/${ids.a2}/create-order`)
        .send({ application_number: 'APP/2026-27/00043' })
        .expect(404);
      expect(razorpay.createOrder).not.toHaveBeenCalled();
      await request(app.getHttpServer())
        .post(`/api/admission/public/fees/${ids.a2}/create-order`)
        .send({ token })
        .expect(201);
      expect(razorpay.createOrder).toHaveBeenCalledTimes(1);

      razorpay.fetchOrderAmount.mockResolvedValue(25000);
      payments.record.mockResolvedValue({ ok: true });
      await request(app.getHttpServer())
        .post(`/api/admission/public/fees/${ids.a2}/verify`)
        .send({
          token,
          razorpay_order_id: 'order_1',
          razorpay_payment_id: 'pay_1',
          razorpay_signature: 'sig',
        })
        .expect(201);
      expect(payments.record).toHaveBeenCalledWith(
        expect.objectContaining({ institute_id: A }),
        ids.a2,
        expect.objectContaining({ idempotency_key: 'pay_1' }),
      );
    });

    it('transition mode "both": an old link still works (with a warning), so links already sent are not broken overnight', async () => {
      process.env.ADMISSION_PUBLIC_PAYMENT_AUTH = 'both';
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      await summary(ids.b1, { application_number: 'APP/2026-27/00042' }).expect(
        200,
      );
      expect(
        warn.mock.calls.some((c) =>
          String(c[0]).includes(`application ${ids.b1}`),
        ),
      ).toBe(true);
      await summary(ids.b1, { application_number: 'APP/2026-27/99999' }).expect(
        404,
      );
      warn.mockRestore();
    });
  },
);
