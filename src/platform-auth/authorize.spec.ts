import vectors from './contract/authorize-vectors.json';
import { PERMISSION_MODULES } from './contract/permission-modules';
import { AuthorizeResult, ListRecord, authorize, authorizeAnyBranch, covers, grantScope, moduleGate, visibleRecords } from './authorize';

/** Every verifier must pass every golden case of the contract (token/authorize-vectors.json). */
describe('authorize: the contract vectors', () => {
  it('has the cases it was written against (28 authorize, 13 list)', () => {
    expect(vectors.authorize).toHaveLength(28);
    expect(vectors.lists).toHaveLength(13);
  });

  it.each(vectors.authorize.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const result: AuthorizeResult = authorize({ mods: c.mods, grants: c.grants }, c.request as never);
    expect(result).toEqual(c.expect);
  });

  it.each(vectors.lists.map((c) => [c.name, c] as const))('list: %s', (_name, c) => {
    expect(visibleRecords({ mods: c.mods, grants: c.grants }, c.sub, c.key, c.records as ListRecord[])).toEqual(c.expectVisible);
  });
});

describe('authorize: rules the vectors rely on', () => {
  it('team is never an enforced scope', () => {
    expect(grantScope({ b: ['*'], p: ['erp.sample.view:team'] }, 'erp.sample.view')).toBeUndefined();
    expect(authorize({ mods: ['erp.front_office'], grants: [{ b: ['*'], p: ['erp.*:team'] }] }, { key: 'erp.sample.view', requiredScope: 'own', branchId: null })).toEqual({
      allowed: false,
      code: 'PERMISSION_DENIED',
    });
  });

  it('wildcards cover what they say and no more', () => {
    expect(covers('*', 'erp.sample.view')).toBe(true);
    expect(covers('erp.*', 'erp.sample.view')).toBe(true);
    expect(covers('erp.*', 'erpx.sample.view')).toBe(false);
    expect(covers('erp.sample.view', 'erp.sample.view')).toBe(true);
    expect(covers('erp.sample', 'erp.sample.view')).toBe(false);
  });

  it('an undefined key is PERMISSION_DENIED, a module that is not bought is MODULE_NOT_LICENSED, platform.* is always on', () => {
    expect(moduleGate([], 'no.such.key')).toEqual({ ok: false, code: 'PERMISSION_DENIED' });
    expect(moduleGate([], 'erp.sample.view')).toEqual({ ok: false, code: 'MODULE_NOT_LICENSED' });
    expect(moduleGate([], 'platform.role.view')).toEqual({ ok: true });
  });

  it('the generated key table knows the sample key and its module', () => {
    expect(PERMISSION_MODULES['erp.sample.view'].module).toBe('erp.front_office');
  });

  describe('authorizeAnyBranch (a list route: the handler filters with scopeFilter)', () => {
    const mods = ['erp.front_office'];
    const req = { key: 'erp.sample.view', requiredScope: 'own' as const };
    it('a user whose only grant is for one branch may call a list route (authorize with no branch would refuse: that is a tenant-level action)', () => {
      const grants = [{ b: ['branch-a'], p: ['erp.sample.view:branch'] }];
      expect(authorizeAnyBranch({ mods, grants }, req)).toEqual({ allowed: true, effectiveScope: 'branch' });
      expect(authorize({ mods, grants }, { ...req, branchId: null })).toEqual({ allowed: false, code: 'PERMISSION_DENIED' });
    });
    it('the widest scope across grants is reported', () => {
      const grants = [{ b: ['a'], p: ['erp.sample.view:own'] }, { b: ['b'], p: ['erp.sample.view:all'] }];
      expect(authorizeAnyBranch({ mods, grants }, req)).toEqual({ allowed: true, effectiveScope: 'all' });
    });
    it('the module gate still applies, wildcards included', () => {
      expect(authorizeAnyBranch({ mods: [], grants: [{ b: ['*'], p: ['*:all'] }] }, req)).toEqual({ allowed: false, code: 'MODULE_NOT_LICENSED' });
    });
    it('no grant for the key, only team, or too low a scope: PERMISSION_DENIED', () => {
      expect(authorizeAnyBranch({ mods, grants: [] }, req)).toEqual({ allowed: false, code: 'PERMISSION_DENIED' });
      expect(authorizeAnyBranch({ mods, grants: [{ b: ['*'], p: ['erp.sample.view:team'] }] }, req)).toEqual({ allowed: false, code: 'PERMISSION_DENIED' });
      expect(authorizeAnyBranch({ mods, grants: [{ b: ['a'], p: ['erp.sample.view:own'] }] }, { ...req, requiredScope: 'branch' })).toEqual({ allowed: false, code: 'PERMISSION_DENIED' });
    });
    it('agrees with visibleRecords: it allows exactly when some record could be visible', () => {
      for (const c of vectors.lists) {
        const token = { mods: c.mods, grants: c.grants };
        const everything = [{ id: 'x', branchId: null, createdBy: c.sub }, ...c.grants.flatMap((g) => g.b.filter((b) => b !== '*').map((b) => ({ id: b, branchId: b, createdBy: c.sub }))), { id: 'any', branchId: 'some-branch', createdBy: c.sub }];
        const allowed = authorizeAnyBranch(token, { key: c.key, requiredScope: 'own' }).allowed;
        expect(allowed).toBe(visibleRecords(token, c.sub, c.key, everything).length > 0);
      }
    });
  });
});
