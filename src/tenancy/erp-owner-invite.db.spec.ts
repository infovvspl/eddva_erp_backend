import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { describeDatabase } from './cli-safety';
import { ErpOwnerInviteService, hashToken } from './erp-owner-invite.service';

/**
 * Owner decision 23 Nov 2026: the ERP owner invite against a real PostgreSQL. Needs ERP_TEST_DATABASE_URL: a LOCAL database
 * whose name ends in _test, migrated (`DATABASE_URL=<url> npx prisma migrate deploy`). It empties the tables it uses.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const P1 = '7c3e9a51-2b4d-4f6a-9c8e-1d2f3a4b5c6d';
const P2 = '8d4f0b62-3c5e-4a7b-8d9f-2e3a4b5c6d7e';

suite('ERP owner invite (real database)', () => {
  let prisma: PrismaClient;
  let svc: ErpOwnerInviteService;
  const env = { ...process.env };

  beforeAll(() => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test'))
      throw new Error(
        'ERP_TEST_DATABASE_URL must be a LOCAL database whose name ends in _test',
      );
    prisma = new PrismaClient({ datasourceUrl: url });
    svc = new ErpOwnerInviteService(prisma as never);
  });
  afterAll(async () => {
    process.env = { ...env };
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    process.env.ERP_WEB_URL = 'http://127.0.0.1:8080/erp/';
    await prisma.$executeRawUnsafe(
      'TRUNCATE erp_password_tokens, erp_branches, erp_tenants, users, roles RESTART IDENTITY CASCADE',
    );
    for (const [id, inst, slug] of [
      [P1, 'inst-new', 'new-one'],
      [P2, 'inst-other', 'other-one'],
    ]) {
      await prisma.erpTenant.create({
        data: {
          institute_id: inst,
          platform_tenant_id: id,
          slug,
          name: slug,
          edition: 'COACHING',
          status: 'ACTIVE',
          source: 'PLATFORM',
        },
      });
    }
  });

  const tokenOf = (link: string | null) =>
    new URL(link!).searchParams.get('token')!;

  it('makes the INSTITUTE_ADMIN role and the owner (no usable password) and a 72 h link; only the hash is stored', async () => {
    const r = await svc.invite(P1, {
      email: 'Owner@New.test',
      name: 'New Owner',
    });
    expect(r).toMatchObject({
      state: 'issued',
      email: 'owner@new.test',
      userCreated: true,
    });
    expect(r!.link).toMatch(
      /^http:\/\/127\.0\.0\.1:8080\/erp\/set-password\?token=[0-9a-f]{64}$/,
    );
    expect(new Date(r!.expiresAt!).getTime() - Date.now()).toBeGreaterThan(
      71.9 * 3600 * 1000,
    );
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: 'owner@new.test' },
      include: { role: true },
    });
    expect(user).toMatchObject({
      instituteId: 'inst-new',
      name: 'New Owner',
      status: 'ACTIVE',
    });
    expect(user.role).toMatchObject({
      roleName: 'INSTITUTE_ADMIN',
      instituteId: 'inst-new',
    });
    const rows = await prisma.erpPasswordToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(hashToken(tokenOf(r!.link)));
    expect(JSON.stringify(rows)).not.toContain(tokenOf(r!.link));
  });

  it('the link sets the password once; then the answer is "accepted" and no new link is made', async () => {
    const r = await svc.invite(P1, {
      email: 'owner@new.test',
      name: 'New Owner',
    });
    await expect(
      svc.setPassword(tokenOf(r!.link), 'Owner#2026erp'),
    ).resolves.toHaveProperty('message');
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: 'owner@new.test' },
    });
    expect(await bcrypt.compare('Owner#2026erp', user.passwordHash)).toBe(true);
    await expect(
      svc.setPassword(tokenOf(r!.link), 'Again#2026erp'),
    ).rejects.toMatchObject({ status: 400 });
    expect(
      await svc.invite(P1, { email: 'owner@new.test', name: 'New Owner' }),
    ).toMatchObject({ state: 'accepted', link: null, userCreated: false });
  });

  it('Resend: a new link, the old one stops working; one user and one role', async () => {
    const first = await svc.invite(P1, {
      email: 'owner@new.test',
      name: 'New Owner',
    });
    const second = await svc.invite(P1, {
      email: 'owner@new.test',
      name: 'New Owner',
    });
    expect(second).toMatchObject({ state: 'issued', userCreated: false });
    await expect(
      svc.setPassword(tokenOf(first!.link), 'Owner#2026erp'),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      svc.setPassword(tokenOf(second!.link), 'Owner#2026erp'),
    ).resolves.toBeDefined();
    expect(await prisma.user.count()).toBe(1);
    expect(
      await prisma.role.count({ where: { instituteId: 'inst-new' } }),
    ).toBe(1);
  });

  it('never touches an existing user: another institute is 409; an account of this institute made by hand is "accepted"', async () => {
    const role = await prisma.role.create({
      data: { instituteId: 'inst-other', roleName: 'INSTITUTE_ADMIN' },
    });
    const before = await prisma.user.create({
      data: {
        instituteId: 'inst-other',
        name: 'Other',
        email: 'taken@x.test',
        passwordHash: 'h1',
        roleId: role.id,
      },
    });
    await expect(
      svc.invite(P1, { email: 'taken@x.test', name: 'X' }),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await prisma.user.findUniqueOrThrow({ where: { id: before.id } }),
    ).toMatchObject({ passwordHash: 'h1', instituteId: 'inst-other' });

    const handMade = await prisma.user.create({
      data: {
        instituteId: 'inst-other',
        name: 'Hand',
        email: 'hand@x.test',
        passwordHash: 'h2',
        roleId: role.id,
      },
    });
    expect(
      await svc.invite(P2, { email: 'hand@x.test', name: 'Hand' }),
    ).toMatchObject({ state: 'accepted', link: null });
    expect(
      await prisma.user.findUniqueOrThrow({ where: { id: handMade.id } }),
    ).toMatchObject({ passwordHash: 'h2' });
    expect(await prisma.erpPasswordToken.count()).toBe(0);
  });

  it('a tenant the ERP does not have yet: null (the route answers 404, the caller tries again)', async () => {
    expect(
      await svc.invite('9e5a1c73-4d6f-4b8c-9eaf-3f4a5b6c7d8f', {
        email: 'a@b.test',
        name: 'AB',
      }),
    ).toBeNull();
    expect(await prisma.user.count()).toBe(0);
  });

  it('an expired link or a weak password is refused', async () => {
    const r = await svc.invite(P1, {
      email: 'owner@new.test',
      name: 'New Owner',
    });
    await expect(
      svc.setPassword(tokenOf(r!.link), 'short'),
    ).rejects.toMatchObject({ status: 400 });
    await prisma.erpPasswordToken.updateMany({
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    await expect(
      svc.setPassword(tokenOf(r!.link), 'Owner#2026erp'),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      svc.setPassword('not-a-token', 'Owner#2026erp'),
    ).rejects.toMatchObject({ status: 400 });
  });
});
