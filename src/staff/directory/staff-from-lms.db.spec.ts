import { PrismaClient } from '@prisma/client';
import { describeDatabase } from '../../tenancy/cli-safety';
import { StaffMembersService } from './staff-members.service';

/**
 * Owner decision 23 Nov 2026 (a teacher is an employee): one ERP staff record per LMS teacher, against a real PostgreSQL.
 * Needs ERP_TEST_DATABASE_URL: a LOCAL, migrated database whose name ends in _test. It empties the staff tables it uses.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
const INST = 'inst-sync-1';
const T1 = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const T2 = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';

suite('ERP staff from the LMS (real database)', () => {
  let prisma: PrismaClient;
  let svc: StaffMembersService;
  const ensure = jest.fn(() => Promise.resolve(undefined));

  beforeAll(() => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test'))
      throw new Error(
        'ERP_TEST_DATABASE_URL must be a LOCAL database whose name ends in _test',
      );
    prisma = new PrismaClient({ datasourceUrl: url });
    const audit = { log: jest.fn(() => Promise.resolve(undefined)) };
    svc = new StaffMembersService(
      prisma as never,
      audit as never,
      {} as never,
      { ensureBalancesForStaffMember: ensure } as never,
      {} as never,
      { assertWritable: jest.fn() } as never,
    );
  });
  afterAll(async () => {
    // leave nothing behind: the tenancy tests count every institute id in the database
    await prisma.$executeRawUnsafe(
      `DELETE FROM staff_members WHERE institute_id IN ('${INST}', 'inst-other')`,
    );
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      `DELETE FROM staff_members WHERE institute_id IN ('${INST}', 'inst-other')`,
    );
    ensure.mockClear();
  });

  const body = (over: object = {}) => ({
    lmsTeacherId: T1,
    employeeId: 'EMP-2026-0001',
    fullName: 'Test Teacher',
    email: 'Test.Teacher@Example.com',
    phone: '+919876543210',
    staffType: 'teaching' as const,
    ...over,
  });

  it('first call: creates the staff record (code = LMS employee ID), linked, marked synced (never pushed back), leave balances set', async () => {
    const r = await svc.upsertFromLms(INST, body());
    expect(r).toMatchObject({ state: 'created', staffCode: 'EMP-2026-0001' });
    const row = await prisma.staffMember.findUniqueOrThrow({
      where: { staff_id: r.staffId },
    });
    expect(row).toMatchObject({
      institute_id: INST,
      staff_code: 'EMP-2026-0001',
      staff_type: 'teaching',
      full_name: 'Test Teacher',
      designation: 'Teacher',
      email: 'test.teacher@example.com',
      phone: '+919876543210',
      lms_teacher_ref: T1,
      lms_sync_status: 'synced',
      created_by: 'lms-sync',
      status: 'active',
    });
    expect(ensure).toHaveBeenCalledWith(INST, r.staffId, 'teaching');
  });

  it('the same call again changes nothing; a new name or phone is kept in step and nothing else moves', async () => {
    const first = await svc.upsertFromLms(INST, body());
    expect(await svc.upsertFromLms(INST, body())).toEqual({
      state: 'unchanged',
      staffId: first.staffId,
      staffCode: 'EMP-2026-0001',
    });
    await prisma.staffMember.update({
      where: { staff_id: first.staffId },
      data: { designation: 'HOD Maths', status: 'resigned' },
    }); // the ERP's own
    const r = await svc.upsertFromLms(
      INST,
      body({ fullName: 'Test Teacher Two', phone: '+919000000001' }),
    );
    expect(r.state).toBe('updated');
    const row = await prisma.staffMember.findUniqueOrThrow({
      where: { staff_id: first.staffId },
    });
    expect(row).toMatchObject({
      full_name: 'Test Teacher Two',
      phone: '+919000000001',
      designation: 'HOD Maths',
      status: 'resigned',
    });
    expect(
      await prisma.staffMember.count({ where: { institute_id: INST } }),
    ).toBe(1);
  });

  it('never touches another staff member: a staff code or e-mail of someone else is a 409 and nothing is written', async () => {
    await prisma.staffMember.create({
      data: {
        institute_id: INST,
        staff_code: 'EMP-2026-0001',
        staff_type: 'non_teaching',
        full_name: 'Hand made',
        designation: 'Clerk',
        email: 'clerk@x.test',
        date_of_joining: new Date(),
      },
    });
    await expect(svc.upsertFromLms(INST, body())).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      svc.upsertFromLms(
        INST,
        body({
          lmsTeacherId: T2,
          employeeId: 'EMP-2026-0002',
          email: 'CLERK@x.test',
        }),
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await prisma.staffMember.count({ where: { institute_id: INST } }),
    ).toBe(1);
    expect(
      await prisma.staffMember.findFirstOrThrow({
        where: { institute_id: INST },
      }),
    ).toMatchObject({ full_name: 'Hand made', lms_teacher_ref: null });
  });

  it('another institute with the same employee ID is a separate record', async () => {
    await svc.upsertFromLms(INST, body());
    const other = await svc.upsertFromLms(
      'inst-other',
      body({ lmsTeacherId: T2 }),
    );
    expect(other.state).toBe('created');
  });
});
