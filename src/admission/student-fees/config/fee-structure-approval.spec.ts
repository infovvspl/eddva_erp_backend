import { FeeStructureApprovalController, FeeStructureApprovalService, feeStructureApprovalEnabled, lineFingerprint } from './fee-structure-approval';

const line = (o: Record<string, unknown> = {}) => ({
  structure_id: 1, amount: '1000', due_date: new Date('2027-04-01'), installment_plan_id: null as number | null, installment_plan: null,
  category: { name: 'Tuition' }, scope: 'class', created_by: 'maker', ...o,
});

function service(lines = [line()], approvals: { structure_id: number; fingerprint: string; approved_by: string; approved_at: Date }[] = []) {
  const prisma = {
    studentFeeStructure: { findMany: jest.fn(async () => lines) },
    studentFeeStructureApproval: { findMany: jest.fn(async () => approvals), upsert: jest.fn(async () => ({})) },
  };
  const audit = { log: jest.fn(async () => undefined) };
  return { svc: new FeeStructureApprovalService(prisma as never, audit as never), prisma, audit };
}
const actor = (id: string, admin = false) => ({ institute_id: 'i1', eddva_user_id: id, role: admin ? 'INSTITUTE_ADMIN' : 'ACCOUNTS', user_type: admin ? 'institute_admin' : 'staff' }) as never;

afterEach(() => delete process.env.ERP_FEE_STRUCTURE_APPROVAL);

describe('fee structure approval', () => {
  it('is off unless it says true, and then its routes answer 404', () => {
    expect(feeStructureApprovalEnabled({})).toBe(false);
    expect(feeStructureApprovalEnabled({ ERP_FEE_STRUCTURE_APPROVAL: 'TRUE' })).toBe(true);
    const svc = { list: jest.fn(), approve: jest.fn() };
    const c = new FeeStructureApprovalController(svc as never);
    expect(() => c.list(actor('a'), 1)).toThrow('Cannot GET');
    expect(() => c.approve(actor('a'), { structure_ids: [1] })).toThrow('Cannot GET');
    expect(svc.approve).not.toHaveBeenCalled();
  });

  it('a change to the amount, date or instalments needs approval again; the way a number is written does not', () => {
    const base = lineFingerprint(line());
    expect(lineFingerprint(line({ amount: '1000.00' }))).toBe(base);
    expect(lineFingerprint(line({ amount: '1100' }))).not.toBe(base);
    expect(lineFingerprint(line({ due_date: new Date('2027-05-01') }))).not.toBe(base);
    expect(lineFingerprint(line({ installment_plan_id: 3, installment_plan: { items: [{ installment_no: 1, percentage: '100', due_date: new Date('2027-04-01') }] } }))).not.toBe(base);
  });

  it('lists a line as approved only while it is as approved', async () => {
    const ok = { structure_id: 1, fingerprint: lineFingerprint(line()), approved_by: 'boss', approved_at: new Date() };
    await expect(service([line()], [ok]).svc.list('i1', 1)).resolves.toMatchObject([{ approved: true, approved_by: 'boss' }]);
    await expect(service([line({ amount: '999' })], [ok]).svc.list('i1', 1)).resolves.toMatchObject([{ approved: false, approved_by: null }]);
  });

  it('approves inside the institute, refuses an unknown line and your own line', async () => {
    const s = service();
    await expect(s.svc.approve(actor('boss'), [1, 1])).resolves.toEqual({ approved: 1 });
    expect((s.prisma.studentFeeStructure.findMany.mock.calls[0] as any)[0].where).toEqual({ institute_id: 'i1', structure_id: { in: [1] } });
    expect(s.audit.log).toHaveBeenCalledTimes(1);
    await expect(service([]).svc.approve(actor('boss'), [9])).rejects.toThrow('not found');
    const own = service();
    await expect(own.svc.approve(actor('maker'), [1])).rejects.toThrow('added yourself');
    expect(own.prisma.studentFeeStructureApproval.upsert).not.toHaveBeenCalled();
  });
});
