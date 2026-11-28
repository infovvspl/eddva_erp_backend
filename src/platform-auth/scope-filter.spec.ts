import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import vectors from './contract/authorize-vectors.json';
import { Grant } from './authorize';
import { MODEL_SCOPES, ScopedModel, supportsOwn, OWN_BRANCH_LIST_MODELS } from './model-scope';
import { PlatformAccess } from './platform-access';
import { scopeFilter } from './scope-filter';
import { matches } from './testing/where-evaluator';

const ME = 'lms_coaching:6f1c2d0e-3b7a-4c58-9e21-5a4d7b8c9f10';
const OTHER = 'lms_coaching:2e7b4c18-9d3a-4f60-a5e1-7c8d9e0f1a2b';
const A = 'a3f5c9d2-7e14-4b86-90ac-1d2e3f4a5b6c';
const B = 'd81b3e60-95fa-4a2c-b7d4-8c0e6f1a2b39';
const C = '3c9f1e2a-6b7d-4c8e-9a1b-2d3e4f5a6b7c';

/** In these tests the ERP branch id of platform branch X is "erp-X", so a mix-up between the two id spaces cannot hide. */
const erpId = (platformId: string) => `erp-${platformId}`;

function requestWith(grants: Grant[], over: Partial<PlatformAccess> = {}): { platformAccess: PlatformAccess } {
  const branches = new Map([A, B, C].map((p) => [p, { id: erpId(p), code: p.slice(0, 4), status: 'ACTIVE' as const }]));
  return {
    platformAccess: {
      userRef: ME,
      instituteId: 'inst-1',
      tenantId: 't',
      platformTenantId: 'pt',
      edition: 'COACHING',
      mods: ['erp.front_office'],
      grants,
      key: 'erp.sample.view',
      effectiveScope: 'all',
      branch: null,
      branches,
      ...over,
    },
  };
}

const row = (branch: string | null, createdBy: string | null = null, institute = 'inst-1') => ({
  institute_id: institute,
  branch_id: branch === null ? null : erpId(branch),
  created_by: createdBy,
});

const visible = (grants: Grant[], rows: Record<string, unknown>[], model: ScopedModel = 'FrontOfficeVisitor') => rows.filter((r) => matches(r, scopeFilter(requestWith(grants), model))).length;

describe('scopeFilter', () => {
  describe('each scope', () => {
    it('own: rows in the grant branches that the caller created, nothing else', () => {
      const rows = [row(A, ME), row(A, OTHER), row(B, ME), row(null, ME), row(A, null)];
      expect(visible([{ b: [A], p: ['erp.sample.view:own'] }], rows)).toBe(1);
    });

    it('branch: every row of the listed branches, no other branch, no branchless row', () => {
      const rows = [row(A, OTHER), row(A, ME), row(B, ME), row(null, ME)];
      expect(visible([{ b: [A], p: ['erp.sample.view:branch'] }], rows)).toBe(2);
    });

    it('branch with "*": every row that has a branch, not the branchless one', () => {
      const rows = [row(A), row(B), row(C), row(null)];
      expect(visible([{ b: ['*'], p: ['erp.sample.view:branch'] }], rows)).toBe(3);
    });

    it('all with "*": the whole institute, branchless rows included', () => {
      const rows = [row(A), row(B), row(null)];
      expect(visible([{ b: ['*'], p: ['erp.sample.view:all'] }], rows)).toBe(3);
    });

    it('all with listed branches is the same as branch: the branchless row stays out', () => {
      const rows = [row(A), row(B), row(null)];
      expect(visible([{ b: [A, B], p: ['erp.sample.view:all'] }], rows)).toBe(2);
    });

    it('own with "*": own rows in any branch, not the branchless one', () => {
      const rows = [row(A, ME), row(B, ME), row(B, OTHER), row(null, ME)];
      expect(visible([{ b: ['*'], p: ['erp.sample.view:own'] }], rows)).toBe(2);
    });

    it('team never contributes: a grant with only team shows nothing', () => {
      expect(visible([{ b: ['*'], p: ['erp.sample.view:team'] }], [row(A, ME), row(null)])).toBe(0);
    });

    it('team next to branch changes nothing', () => {
      expect(visible([{ b: [A], p: ['erp.sample.view:team', 'erp.sample.view:branch'] }], [row(A), row(B)])).toBe(1);
    });
  });

  describe('always', () => {
    it('another institute is never visible, whatever the grants', () => {
      expect(visible([{ b: ['*'], p: ['erp.sample.view:all'] }], [row(A, ME, 'inst-2'), row(null, ME, 'inst-2')])).toBe(0);
      expect(scopeFilter(requestWith([{ b: ['*'], p: ['erp.sample.view:all'] }]), 'FrontOfficeVisitor')).toEqual({ AND: [{ institute_id: 'inst-1' }, { OR: [{}] }] });
    });

    it('the institute comes from the access (the registry), not from anything in the grants', () => {
      const req = requestWith([{ b: ['*'], p: ['erp.sample.view:all'] }], { instituteId: 'inst-77' });
      expect(JSON.stringify(scopeFilter(req, 'FrontOfficeDepartment'))).toContain('inst-77');
    });

    it('no clause at all is an explicit empty filter, never an empty OR (Prisma ignores an empty OR nested in an AND and returns everything)', () => {
      const where = scopeFilter(requestWith([]), 'FrontOfficeVisitor');
      expect(where).toEqual({ AND: [{ institute_id: 'inst-1' }, { branch_id: { in: [] } }] });
      expect(JSON.stringify(where)).not.toContain('"OR":[]');
    });

    it('no grant, or no grant for this key: matches nothing', () => {
      expect(visible([], [row(A, ME)])).toBe(0);
      expect(visible([{ b: ['*'], p: ['erp.other.view:all'] }], [row(A, ME)])).toBe(0);
    });

    it('a branch the ERP does not know matches nothing (and does not widen the grant)', () => {
      expect(visible([{ b: ['99999999-0000-4000-8000-000000000000'], p: ['erp.sample.view:all'] }], [row(A), row(null)])).toBe(0);
      expect(visible([{ b: ['99999999-0000-4000-8000-000000000000', A], p: ['erp.sample.view:all'] }], [row(A), row(B)])).toBe(1);
    });

    it('the platform branch id is translated to the ERP branch id (the two spaces are never mixed)', () => {
      const where = JSON.stringify(scopeFilter(requestWith([{ b: [A], p: ['erp.sample.view:branch'] }]), 'FrontOfficeVisitor'));
      expect(where).toContain(erpId(A));
      expect(where).not.toContain(`"${A}"`);
    });

    it('a table with no owner column cannot honour own: an own grant shows nothing there (fails closed)', () => {
      expect(supportsOwn('FrontOfficeDepartment')).toBe(false);
      const rows = [row(A, ME)];
      expect(visible([{ b: [A], p: ['erp.sample.view:own'] }], rows, 'FrontOfficeDepartment')).toBe(0);
      expect(visible([{ b: [A], p: ['erp.sample.view:branch'] }], rows, 'FrontOfficeDepartment')).toBe(1);
    });

    it('a platform reference in created_by is matched exactly: a legacy id does not collide with it', () => {
      expect(visible([{ b: [A], p: ['erp.sample.view:own'] }], [row(A, '42'), row(A, 'lms_coaching:6f1c2d0e'), row(A, ME)])).toBe(1);
    });

    it('an unknown model fails loudly instead of returning an unfiltered query', () => {
      expect(() => scopeFilter(requestWith([]), 'NoSuchModel' as ScopedModel)).toThrow(/no scope layout/);
    });

    it('a request that no platform guard authorised cannot be filtered', () => {
      expect(() => scopeFilter({}, 'FrontOfficeVisitor')).toThrow(ForbiddenException);
    });
  });

  describe('grants are never flattened', () => {
    const grants: Grant[] = [
      { b: [A], p: ['erp.sample.view:own'] },
      { b: [B], p: ['erp.sample.view:all'] },
    ];
    it('Sales Executive in A + Branch Admin in B: own rows in A, everything in B, nothing in C', () => {
      const rows = [row(A, ME), row(A, OTHER), row(B, OTHER), row(B, ME), row(C, ME), row(null, ME)];
      const got = rows.filter((r) => matches(r, scopeFilter(requestWith(grants), 'FrontOfficeVisitor')));
      expect(got).toEqual([rows[0], rows[2], rows[3]]);
    });
    it('one clause per grant', () => {
      const where = scopeFilter(requestWith(grants), 'FrontOfficeVisitor') as { AND: [unknown, { OR: unknown[] }] };
      expect(where.AND[1].OR).toHaveLength(2);
    });
    it('the order of the grants does not change the answer', () => {
      const rows = [row(A, ME), row(A, OTHER), row(B, OTHER), row(C, ME)];
      const f = (g: Grant[]) => rows.filter((r) => matches(r, scopeFilter(requestWith(g), 'FrontOfficeVisitor')));
      expect(f([...grants].reverse())).toEqual(f(grants));
    });
  });

  describe('against the contract list vectors (the same cases authorize() runs)', () => {
    // A test-only model that treats BOTH created_by and assigned_to as owner columns, as the vectors do ("created or assigned to").
    beforeAll(() => {
      (MODEL_SCOPES as Record<string, unknown>).VectorModel = { instituteField: 'institute_id', branchField: 'branch_id', ownerFields: ['created_by', 'assigned_to'] };
    });
    afterAll(() => {
      delete (MODEL_SCOPES as Record<string, unknown>).VectorModel;
    });

    it.each(vectors.lists.map((c) => [c.name, c] as const))('%s', (_n, c) => {
      const branches = new Map([A, B, C].map((p) => [p, { id: erpId(p), code: p.slice(0, 4), status: 'ACTIVE' as const }]));
      const req = requestWith(c.grants as Grant[], { userRef: c.sub, mods: c.mods, key: c.key, branches });
      // The module gate belongs to the guard (authorize), so a module that is not bought never gets as far as a filter.
      const records = c.records.map((r) => ({ id: r.id, institute_id: 'inst-1', branch_id: r.branchId === null ? null : erpId(r.branchId), created_by: r.createdBy, assigned_to: r.assignedTo }));
      const guarded = c.mods.includes('erp.front_office') || !c.key.startsWith('erp.');
      const got = guarded ? records.filter((r) => matches(r, scopeFilter(req, 'VectorModel' as ScopedModel))).map((r) => r.id) : [];
      expect(got).toEqual(c.expectVisible);
    });
  });

  describe('the layout table against the Prisma schema', () => {
    const models = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, new Set(m.fields.map((f) => f.name))]));

    it.each(Object.entries(MODEL_SCOPES))('%s: every column named exists', (name, layout) => {
      const fields = models.get(name);
      expect(fields).toBeDefined();
      expect(fields!.has(layout.instituteField)).toBe(true);
      expect(fields!.has(layout.branchField)).toBe(true);
      for (const owner of layout.ownerFields) expect(fields!.has(owner)).toBe(true);
    });

    it('covers exactly the 38 tables (Front Office, Admission, student fees, staff, transport, hostel, and the Accounts voucher with its camelCase columns) that carry both an institute and a branch column', () => {
      const has = (m: { fields: readonly { name: string }[] }, name: string) => m.fields.some((f) => f.name === name);
      const withBoth = Prisma.dmmf.datamodel.models
        .filter((m) => (has(m, 'institute_id') && has(m, 'branch_id')) || (has(m, 'instituteId') && has(m, 'branchId')))
        .map((m) => m.name)
        .filter((n) => !OWN_BRANCH_LIST_MODELS.includes(n)); // their branch is the module's own list, not the platform branch
      expect(Object.keys(MODEL_SCOPES).sort()).toEqual(withBoth.sort());
      expect(withBoth).toHaveLength(38);
    });

    it('owner columns are exactly the tables that have a created_by column', () => {
      const withCreatedBy = Object.keys(MODEL_SCOPES).filter((n) => models.get(n)!.has('created_by'));
      expect(Object.entries(MODEL_SCOPES).filter(([, l]) => l.ownerFields.length > 0).map(([n]) => n).sort()).toEqual(withCreatedBy.sort());
      expect(withCreatedBy).toHaveLength(17);
    });

    it('created_by is a text column (it can hold lms_coaching:<uuid>)', () => {
      for (const name of Object.keys(MODEL_SCOPES)) {
        const f = Prisma.dmmf.datamodel.models.find((m) => m.name === name)!.fields.find((x) => x.name === 'created_by');
        if (f) expect(f.type).toBe('String');
      }
    });
  });
});
