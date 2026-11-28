import {
  allocateOldestFirst,
  chargeState,
  computeLateFee,
  daysBetween,
  distributeDiscount,
  fromPaise,
  percentsSumTo100,
  splitByPercent,
  toPaise,
  type DiscountTarget,
  type LateFeeRule,
} from './fee-math.util';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe('paise conversion', () => {
  it('rounds to whole paise and handles Decimal-like input', () => {
    expect(toPaise(10.005)).toBe(1001);
    expect(toPaise('1234.50')).toBe(123450);
    expect(toPaise({ toString: () => '0.10' })).toBe(10);
    expect(toPaise(null)).toBe(0);
    expect(fromPaise(123450)).toBe(1234.5);
  });
  it('0.1 + 0.2 style sums stay exact in paise', () => {
    expect(toPaise(0.1) + toPaise(0.2)).toBe(toPaise(0.3));
  });
});

describe('splitByPercent', () => {
  it('always adds up to the total, leftover paisa on the last part', () => {
    const parts = splitByPercent(10000, [33.33, 33.33, 33.34]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(10000);
    expect(parts).toEqual([3333, 3333, 3334]);
  });
  it('splits an awkward total without losing a paisa', () => {
    const parts = splitByPercent(100001, [50, 25, 25]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100001);
  });
  it('percentsSumTo100 tolerates decimal noise but not a real gap', () => {
    expect(percentsSumTo100([33.33, 33.33, 33.34])).toBe(true);
    expect(percentsSumTo100([50, 40])).toBe(false);
  });
});

describe('daysBetween', () => {
  it('counts calendar days, ignoring time of day', () => {
    expect(daysBetween(d('2027-04-01'), d('2027-04-11'))).toBe(10);
    expect(daysBetween(new Date('2027-04-01T23:59:00Z'), new Date('2027-04-02T00:01:00Z'))).toBe(1);
    expect(daysBetween(d('2027-04-10'), d('2027-04-01'))).toBe(-9);
  });
});

describe('computeLateFee', () => {
  const base: LateFeeRule = { enabled: true, type: 'flat', value: 100, graceDays: 5, cap: null };
  const due = d('2027-04-10');

  it('is zero when disabled, on time, or inside the grace period', () => {
    expect(computeLateFee({ ...base, enabled: false }, due, d('2027-05-30'), 500000)).toBe(0);
    expect(computeLateFee(base, due, d('2027-04-10'), 500000)).toBe(0);
    expect(computeLateFee(base, due, d('2027-04-15'), 500000)).toBe(0); // exactly on the last grace day
    expect(computeLateFee(base, due, d('2027-04-16'), 500000)).toBe(10000); // first chargeable day
  });
  it('flat is charged once, however late', () => {
    expect(computeLateFee(base, due, d('2027-09-01'), 500000)).toBe(10000);
  });
  it('per_day grows with each day past the grace period', () => {
    const r: LateFeeRule = { ...base, type: 'per_day', value: 10 };
    expect(computeLateFee(r, due, d('2027-04-16'), 500000)).toBe(1000);
    expect(computeLateFee(r, due, d('2027-04-25'), 500000)).toBe(10000);
  });
  it('percent is taken from the principal, once', () => {
    const r: LateFeeRule = { ...base, type: 'percent', value: 2 };
    expect(computeLateFee(r, due, d('2027-04-20'), 1000000)).toBe(20000);
  });
  it('the cap limits it', () => {
    const r: LateFeeRule = { ...base, type: 'per_day', value: 100, cap: 500 };
    expect(computeLateFee(r, due, d('2027-06-01'), 500000)).toBe(50000);
  });
  it('is zero when there is nothing to base it on', () => {
    expect(computeLateFee(base, due, d('2027-06-01'), 0)).toBe(0);
  });
});

describe('allocateOldestFirst', () => {
  const charges = [
    { charge_id: 3, due_date: d('2027-07-01'), installment_no: 3, due: 100000 },
    { charge_id: 1, due_date: d('2027-04-01'), installment_no: 1, due: 100000 },
    { charge_id: 2, due_date: d('2027-04-01'), installment_no: 2, due: 50000 },
    { charge_id: 4, due_date: d('2027-01-01'), installment_no: 0, due: 0 },
  ];
  it('fills the oldest due date first, then installment order', () => {
    const { lines, unallocated } = allocateOldestFirst(charges, 120000);
    expect(lines).toEqual([
      { charge_id: 1, amount: 100000 },
      { charge_id: 2, amount: 20000 },
    ]);
    expect(unallocated).toBe(0);
  });
  it('skips settled charges and reports what could not be placed', () => {
    const { lines, unallocated } = allocateOldestFirst(charges, 300000);
    expect(lines.map((l) => l.charge_id)).toEqual([1, 2, 3]);
    expect(unallocated).toBe(50000);
  });
  it('a partial payment leaves the later charges untouched', () => {
    const { lines } = allocateOldestFirst(charges, 40000);
    expect(lines).toEqual([{ charge_id: 1, amount: 40000 }]);
  });
});

describe('distributeDiscount', () => {
  const targets: DiscountTarget[] = [
    { charge_id: 1, category_id: 10, due_date: d('2027-04-01'), installment_no: 1, amount: 100000, room: 100000 },
    { charge_id: 2, category_id: 10, due_date: d('2027-07-01'), installment_no: 2, amount: 100000, room: 100000 },
    { charge_id: 3, category_id: 20, due_date: d('2027-04-01'), installment_no: 0, amount: 50000, room: 50000 },
  ];
  it('percent applies to every matching charge', () => {
    const m = distributeDiscount({ mode: 'percent', value: 10, category_id: null }, targets);
    expect(m.get(1)).toBe(10000);
    expect(m.get(2)).toBe(10000);
    expect(m.get(3)).toBe(5000);
    expect(m.size).toBe(3);
  });
  it('a category filter limits what is discounted', () => {
    const m = distributeDiscount({ mode: 'percent', value: 50, category_id: 20 }, targets);
    expect([...m.keys()]).toEqual([3]);
  });
  it('a fixed amount is spent oldest-due first and never exceeds the total', () => {
    const m = distributeDiscount({ mode: 'amount', value: 1500, category_id: 10 }, targets);
    expect(m.get(1)).toBe(100000);
    expect(m.get(2)).toBe(50000);
    expect([...m.values()].reduce((a, b) => a + b, 0)).toBe(150000);
  });
  it('never takes more than the room left on a charge', () => {
    const tight = targets.map((t) => (t.charge_id === 1 ? { ...t, room: 2500 } : t));
    const m = distributeDiscount({ mode: 'percent', value: 100, category_id: 10 }, tight);
    expect(m.get(1)).toBe(2500);
  });
});

describe('chargeState', () => {
  const today = d('2027-05-01');
  it('classifies a charge', () => {
    expect(chargeState({ cancelled: true, payable: 100, paid: 0, dueDate: d('2027-01-01'), today })).toBe('cancelled');
    expect(chargeState({ cancelled: false, payable: 100, paid: 100, dueDate: d('2027-01-01'), today })).toBe('paid');
    expect(chargeState({ cancelled: false, payable: 100, paid: 40, dueDate: d('2027-01-01'), today })).toBe('overdue');
    expect(chargeState({ cancelled: false, payable: 100, paid: 40, dueDate: d('2027-06-01'), today })).toBe('partial');
    expect(chargeState({ cancelled: false, payable: 100, paid: 0, dueDate: d('2027-06-01'), today })).toBe('pending');
    // due today is not yet overdue
    expect(chargeState({ cancelled: false, payable: 100, paid: 0, dueDate: today, today })).toBe('pending');
  });
});
