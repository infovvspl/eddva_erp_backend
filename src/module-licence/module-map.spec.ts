import { ERP_MODULES } from '../platform-auth/contract/erp-modules';
import { EXEMPT_PREFIXES, PREFIX_RULES, UNLISTED_IN_LMS_CATALOGUE, classify, legacyPathOf, prefixOf } from './module-map';

describe('prefixOf', () => {
  it.each([
    ['/api/hostel/rooms/:id', 'api/hostel'],
    ['api/hostel', 'api/hostel'],
    ['/api/student-fees/auth/sso', 'api/student-fees'],
    ['/api/hostel/rooms?x=1', 'api/hostel'],
    ['/erp-modules/enabled', 'erp-modules'],
    ['/audit-logs', 'audit-logs'],
    ['/internal/platform/tenants', 'internal'],
    ['/', ''],
    ['', ''],
    ['/api', 'api'],
  ])('%s -> %p', (path, prefix) => {
    expect(prefixOf(path)).toBe(prefix);
  });
});

describe('the prefix rules', () => {
  it('map the 15 ERP prefixes, each to a module that exists in the contract', () => {
    expect(PREFIX_RULES).toHaveLength(15);
    for (const rule of PREFIX_RULES) {
      expect(rule.modules.length).toBeGreaterThan(0);
      for (const m of rule.modules) expect(ERP_MODULES[m]).toBeDefined();
    }
  });

  it('use every ERP module of the contract except erp.sales, which shares the admission prefix', () => {
    const used = new Set(PREFIX_RULES.flatMap((r) => r.modules));
    expect([...Object.keys(ERP_MODULES)].filter((m) => !used.has(m))).toEqual([]);
    expect(PREFIX_RULES.find((r) => r.prefix === 'api/admission')!.modules).toEqual(['erp.admission', 'erp.sales']);
  });

  it('agree with the path the LMS catalogue stores (modules.yaml legacyPath): api/<x> belongs to the module whose path is /<x>', () => {
    for (const rule of PREFIX_RULES) {
      const primary = rule.modules[0];
      expect({ prefix: rule.prefix, path: legacyPathOf(primary) }).toEqual({ prefix: rule.prefix, path: `/${rule.prefix.replace(/^api\//, '')}` });
    }
  });

  it('the primary module of a prefix is the one an old-style login is checked against, so it has a legacy path (erp.sales is /sales-crm)', () => {
    expect(legacyPathOf('erp.sales')).toBe('/sales-crm');
    for (const rule of PREFIX_RULES) expect(legacyPathOf(rule.modules[0])).not.toBeNull();
  });

  it('erp.fees is /student-fees and erp.hr is /staff (confirmed in the contract)', () => {
    expect(legacyPathOf('erp.fees')).toBe('/student-fees');
    expect(legacyPathOf('erp.hr')).toBe('/staff');
  });

  it('exempt prefixes do not overlap a gated prefix', () => {
    for (const e of EXEMPT_PREFIXES) expect(PREFIX_RULES.some((r) => r.prefix === e)).toBe(false);
  });

  it('the modules the LMS catalogue does not list are exactly erp.attendance, erp.fees, erp.hr and erp.sales, and all are real modules', () => {
    expect([...UNLISTED_IN_LMS_CATALOGUE].sort()).toEqual(['erp.attendance', 'erp.fees', 'erp.hr', 'erp.sales']);
    for (const m of UNLISTED_IN_LMS_CATALOGUE) expect(ERP_MODULES[m]).toBeDefined();
  });
});

describe('classify', () => {
  it('gated, exempt and unmapped', () => {
    expect(classify('/api/hostel/rooms')).toMatchObject({ kind: 'gated', rule: { prefix: 'api/hostel' } });
    expect(classify('/api/auth/login')).toEqual({ kind: 'exempt' });
    expect(classify('/')).toEqual({ kind: 'exempt' });
    expect(classify('/api/brand-new-module/things')).toEqual({ kind: 'unmapped', prefix: 'api/brand-new-module' });
    expect(classify('/something-else')).toEqual({ kind: 'unmapped', prefix: 'something-else' });
  });

  it('a prefix only matches whole segments: api/hostelx is not api/hostel', () => {
    expect(classify('/api/hostelx/rooms')).toEqual({ kind: 'unmapped', prefix: 'api/hostelx' });
  });
});
