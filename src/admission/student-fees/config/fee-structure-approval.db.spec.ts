import { PrismaClient } from '@prisma/client';
import { describeDatabase } from '../../../tenancy/cli-safety';
import { StudentFeeStructuresService } from './fee-config.services';
import { FeeStructureApprovalService } from './fee-structure-approval';

/**
 * Fee structure approval against a REAL PostgreSQL: it stays inside the institute, and generation is refused until every active
 * line is approved as it stands. OFF unless ERP_TEST_DATABASE_URL is set; refuses anything but a LOCAL database ending in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(60_000);

const MINE = 'inst-fee-approval';
const THEIRS = 'inst-fee-approval-other';

suite('fee structure approval (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  const audit = { log: jest.fn(async () => undefined) };
  const actor = (inst: string) => ({ institute_id: inst, eddva_user_id: 'checker', role: 'ACCOUNTS', user_type: 'staff' }) as never;
  let mine = { session: 0, line: 0 };
  let theirs = { session: 0, line: 0 };

  const clean = async () => {
    const where = { institute_id: { in: [MINE, THEIRS] } };
    await prisma.studentFeeStructureApproval.deleteMany({ where });
    await prisma.studentFeeStructure.deleteMany({ where });
    await prisma.studentFeeCategory.deleteMany({ where });
    await prisma.admissionAcademicSession.deleteMany({ where });
    await prisma.admissionProgram.deleteMany({ where });
  };

  const seed = async (inst: string) => {
    const session = await prisma.admissionAcademicSession.create({
      data: { institute_id: inst, name: '2027-28', start_date: new Date('2027-04-01'), end_date: new Date('2028-03-31') },
    });
    const category = await prisma.studentFeeCategory.create({ data: { institute_id: inst, name: 'Tuition', code: 'TUI' } });
    const program = await prisma.admissionProgram.create({ data: { institute_id: inst, name: 'Class 9', level: 'school' } });
    const line = await prisma.studentFeeStructure.create({
      data: {
        institute_id: inst, session_id: session.session_id, scope: 'class', scope_key: `class:${program.program_id}`, program_id: program.program_id, category_id: category.category_id,
        amount: 1000, due_date: new Date('2027-04-10'), created_by: 'maker',
      },
    });
    return { session: session.session_id, line: line.structure_id };
  };

  beforeAll(async () => {
    describeDatabase(url!);
    const u = new URL(url!);
    if (!['127.0.0.1', 'localhost', '::1'].includes(u.hostname) || !u.pathname.endsWith('_test')) throw new Error('ERP_TEST_DATABASE_URL must be a LOCAL *_test database');
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await clean();
    mine = await seed(MINE);
    theirs = await seed(THEIRS);
  });
  afterAll(async () => {
    delete process.env.ERP_FEE_STRUCTURE_APPROVAL;
    if (prisma) {
      await clean();
      await prisma.$disconnect();
    }
  });

  const approvals = () => new FeeStructureApprovalService(prisma as never, audit as never);
  const structures = () => new StudentFeeStructuresService(prisma as never, {} as never, {} as never, {} as never);

  it('another institute’s line cannot be approved or seen', async () => {
    await expect(approvals().approve(actor(MINE), [theirs.line])).rejects.toThrow('not found');
    await expect(approvals().list(MINE, theirs.session)).resolves.toEqual([]);
    await expect(prisma.studentFeeStructureApproval.count({ where: { structure_id: theirs.line } })).resolves.toBe(0);
  });

  it('switch off: nothing is refused', async () => {
    delete process.env.ERP_FEE_STRUCTURE_APPROVAL;
    await expect(structures().assertApproved(MINE, mine.session)).resolves.toBeUndefined();
  });

  it('refused until approved, and again after the amount changes', async () => {
    process.env.ERP_FEE_STRUCTURE_APPROVAL = 'true';
    await expect(structures().assertApproved(MINE, mine.session)).rejects.toThrow('await approval');
    await approvals().approve(actor(MINE), [mine.line]);
    await expect(structures().assertApproved(MINE, mine.session)).resolves.toBeUndefined();
    await expect(approvals().list(MINE, mine.session)).resolves.toMatchObject([{ approved: true, approved_by: 'checker' }]);
    await expect(structures().assertApproved(THEIRS, theirs.session)).rejects.toThrow('await approval');

    await prisma.studentFeeStructure.update({ where: { structure_id: mine.line }, data: { amount: 1200 } });
    await expect(structures().assertApproved(MINE, mine.session)).rejects.toThrow('await approval');
  });
});
