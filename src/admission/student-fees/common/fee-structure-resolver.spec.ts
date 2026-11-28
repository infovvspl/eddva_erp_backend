import { expandLine, pickEffectiveLines, type StructureLine } from './fee-structure-resolver';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const line = (over: Partial<StructureLine>): StructureLine => ({
  structure_id: 1,
  scope: 'class',
  category_id: 1,
  amount: 1000,
  due_date: d('2027-04-10'),
  installment_plan_id: null,
  branch_id: null,
  program_id: 5,
  confirmation_id: null,
  ...over,
});
const student = { confirmation_id: 9, program_id: 5, branch_id: 2 };

describe('pickEffectiveLines', () => {
  it('a student line replaces the class line, which replaces the branch line, per category', () => {
    const lines = [
      line({ structure_id: 1, scope: 'branch', branch_id: 2, program_id: null, category_id: 1, amount: 100 }),
      line({ structure_id: 2, scope: 'class', category_id: 1, amount: 200 }),
      line({ structure_id: 3, scope: 'student', confirmation_id: 9, program_id: null, category_id: 1, amount: 300 }),
      line({ structure_id: 4, scope: 'branch', branch_id: 2, program_id: null, category_id: 2, amount: 50 }),
    ];
    const picked = pickEffectiveLines(lines, student);
    expect(picked.map((l) => [l.category_id, l.structure_id])).toEqual([
      [1, 3],
      [2, 4],
    ]);
  });
  it('ignores lines for other classes, branches and students', () => {
    const lines = [
      line({ structure_id: 1, scope: 'class', program_id: 6 }),
      line({ structure_id: 2, scope: 'branch', branch_id: 3, program_id: null }),
      line({ structure_id: 3, scope: 'student', confirmation_id: 10, program_id: null }),
    ];
    expect(pickEffectiveLines(lines, student)).toEqual([]);
  });
  it('a branch line does not apply to a student whose class has no branch', () => {
    const lines = [line({ scope: 'branch', branch_id: 2, program_id: null })];
    expect(pickEffectiveLines(lines, { ...student, branch_id: null })).toEqual([]);
  });
  it('a student line of 0 wins and so waives the category', () => {
    const lines = [line({ structure_id: 1, scope: 'class', amount: 500 }), line({ structure_id: 2, scope: 'student', confirmation_id: 9, program_id: null, amount: 0 })];
    const [only] = pickEffectiveLines(lines, student);
    expect(only.structure_id).toBe(2);
    expect(expandLine(only, 'Transport', null)).toEqual([]);
  });
});

describe('expandLine', () => {
  it('one charge when there is no plan', () => {
    const [c] = expandLine(line({ amount: '45000.50' }), 'Tuition', null);
    expect(c).toMatchObject({ source_key: 'cat:1:0', installment_no: 0, label: 'Tuition', amount: 4500050 });
  });
  it('splits over an installment plan and the parts add up exactly', () => {
    const plan = [
      { installment_no: 1, label: 'Term 1', percentage: '33.33', due_date: d('2027-04-10') },
      { installment_no: 2, label: 'Term 2', percentage: '33.33', due_date: d('2027-08-10') },
      { installment_no: 3, label: 'Term 3', percentage: '33.34', due_date: d('2027-12-10') },
    ];
    const charges = expandLine(line({ amount: 10000, installment_plan_id: 1 }), 'Tuition', plan);
    expect(charges.map((c) => c.label)).toEqual(['Tuition – Term 1', 'Tuition – Term 2', 'Tuition – Term 3']);
    expect(charges.map((c) => c.source_key)).toEqual(['cat:1:1', 'cat:1:2', 'cat:1:3']);
    expect(charges.reduce((s, c) => s + c.amount, 0)).toBe(1000000);
    expect(charges[2].due_date).toEqual(d('2027-12-10'));
  });
});
