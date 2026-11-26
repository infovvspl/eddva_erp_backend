import { ConflictException } from '@nestjs/common';
import { PlatformBranchDto, PlatformTenantDto } from './platform-tenants.dto';
import { PlatformTenantsService } from './platform-tenants.service';
import { FakePrisma } from './testing/fake-prisma';

const T1 = '0b8e7a52-61d4-4c0f-8a3e-2f6d9c1b4e77';
const T2 = '11111111-2222-4333-8444-555555555555';
const B1 = 'a3f5c9d2-7e14-4b86-90ac-1d2e3f4a5b6c';
const B2 = 'd81b3e60-95fa-4a2c-b7d4-8c0e6f1a2b39';
const B3 = '99999999-aaaa-4bbb-8ccc-dddddddddddd';

const branch = (over: Partial<PlatformBranchDto> = {}): PlatformBranchDto => ({ platformBranchId: B1, name: 'Main branch', code: 'MAIN', ...over });
const body = (over: Partial<PlatformTenantDto> = {}): PlatformTenantDto => ({
  platformTenantId: T1,
  instituteId: 'edunet',
  slug: 'edunet',
  name: 'EduNet',
  edition: 'COACHING',
  status: 'TRIAL',
  branches: [branch(), branch({ platformBranchId: B2, name: 'City branch', code: 'CITY' })],
  ...over,
});

function setup() {
  const db = new FakePrisma();
  const invalidate = jest.fn();
  const service = new PlatformTenantsService(db as never, { invalidate } as never);
  return { db, service, invalidate };
}

describe('PlatformTenantsService.upsert', () => {
  describe('a new tenant', () => {
    it('creates it with its branches, source PLATFORM, and reports what it did', async () => {
      const { service, db } = setup();
      const r = await service.upsert(body());
      expect(r).toMatchObject({
        created: true,
        changed: true,
        tenant: { instituteId: 'edunet', platformTenantId: T1, slug: 'edunet', status: 'TRIAL' },
      });
      expect(r.branches.map((b) => [b.code, b.created, b.status])).toEqual([['MAIN', true, 'ACTIVE'], ['CITY', true, 'ACTIVE']]);
      expect(db.tenants.rows[0]).toMatchObject({ source: 'PLATFORM', edition: 'COACHING', name: 'EduNet' });
      expect(db.branches.rows.map((b) => b.tenant_id)).toEqual([r.tenant.id, r.tenant.id]);
    });

    it('works without branches and without a slug', async () => {
      const { service } = setup();
      const r = await service.upsert(body({ branches: undefined, slug: undefined }));
      expect(r.created).toBe(true);
      expect(r.tenant.slug).toBeNull();
      expect(r.branches).toEqual([]);
    });

    it('creates a branch that arrives already CLOSED with a closed_at', async () => {
      const { service, db } = setup();
      await service.upsert(body({ branches: [branch({ status: 'CLOSED' })] }));
      expect(db.branches.rows[0]).toMatchObject({ status: 'CLOSED' });
      expect(db.branches.rows[0].closed_at).toBeInstanceOf(Date);
    });

    it('drops the in-process cache of that institute so the change is seen at once', async () => {
      const { service, invalidate } = setup();
      await service.upsert(body());
      expect(invalidate).toHaveBeenCalledWith('edunet');
    });
  });

  describe('idempotent: the same body twice changes nothing', () => {
    it('the second call reports changed false, creates nothing, and leaves every row as it was', async () => {
      const { service, db } = setup();
      await service.upsert(body());
      const snapshot = JSON.stringify([db.tenants.rows, db.branches.rows]);
      const again = await service.upsert(body());
      expect(again).toMatchObject({ created: false, changed: false });
      expect(again.branches.every((b) => !b.created && !b.changed)).toBe(true);
      expect(JSON.stringify([db.tenants.rows, db.branches.rows])).toBe(snapshot);
      expect(db.tenants.rows).toHaveLength(1);
      expect(db.branches.rows).toHaveLength(2);
    });
  });

  describe('updates', () => {
    it('changes name, edition and status, and reports changed', async () => {
      const { service, db } = setup();
      await service.upsert(body());
      const r = await service.upsert(body({ name: 'EduNet Coaching', status: 'ACTIVE', edition: 'SCHOOL' }));
      expect(r).toMatchObject({ created: false, changed: true, tenant: { status: 'ACTIVE' } });
      expect(db.tenants.rows[0]).toMatchObject({ name: 'EduNet Coaching', status: 'ACTIVE', edition: 'SCHOOL' });
    });

    it('SUSPENDED is stored (the tenant check will refuse it)', async () => {
      const { service, db } = setup();
      await service.upsert(body());
      await service.upsert(body({ status: 'SUSPENDED' }));
      expect(db.tenants.rows[0].status).toBe('SUSPENDED');
    });

    it('adds a new branch and renames or re-codes an existing one, never deleting the others', async () => {
      const { service, db } = setup();
      await service.upsert(body());
      const r = await service.upsert(body({ branches: [branch({ name: 'Head office', code: 'HEAD' }), branch({ platformBranchId: B3, name: 'North', code: 'NORTH' })] }));
      expect(r.branches.map((b) => [b.code, b.created, b.changed])).toEqual([['HEAD', false, true], ['NORTH', true, true]]);
      expect(db.branches.rows.map((b) => b.code).sort()).toEqual(['CITY', 'HEAD', 'NORTH']); // CITY was not in the body and is untouched
    });

    it('closes a branch (status CLOSED and closed_at), and closing again changes nothing', async () => {
      const { service, db } = setup();
      await service.upsert(body());
      const r = await service.upsert(body({ branches: [branch({ status: 'CLOSED' })] }));
      expect(r.branches[0]).toMatchObject({ status: 'CLOSED', changed: true });
      const closedAt = db.branches.rows.find((b) => b.code === 'MAIN')!.closed_at;
      expect(closedAt).toBeInstanceOf(Date);
      const again = await service.upsert(body({ branches: [branch({ status: 'CLOSED' })] }));
      expect(again.branches[0].changed).toBe(false);
      expect(db.branches.rows.find((b) => b.code === 'MAIN')!.closed_at).toEqual(closedAt);
    });

    it('a CLOSED branch never reopens (409), and nothing else in the call is applied', async () => {
      const { service, db } = setup();
      await service.upsert(body({ branches: [branch({ status: 'CLOSED' })] }));
      await expect(service.upsert(body({ name: 'Renamed', branches: [branch({ status: 'ACTIVE' })] }))).rejects.toBeInstanceOf(ConflictException);
      expect(db.tenants.rows[0].name).toBe('EduNet'); // rolled back with the rest
      expect(db.branches.rows[0].status).toBe('CLOSED');
    });

    it('a branch sent again WITHOUT a status keeps the status it has: a closed branch stays closed, no error, no change', async () => {
      const { service, db } = setup();
      await service.upsert(body({ branches: [branch({ status: 'CLOSED' })] }));
      const r = await service.upsert(body({ branches: [branch()] }));
      expect(r.branches[0]).toMatchObject({ status: 'CLOSED', changed: false });
      expect(db.branches.rows[0].status).toBe('CLOSED');
    });
  });

  describe('linking a school that already exists without a platform tenant', () => {
    function withBackfilledSchool() {
      const s = setup();
      s.db.tenants.create({ institute_id: 'edunet', name: 'edunet', edition: 'SCHOOL', status: 'ACTIVE', source: 'BACKFILL' });
      return s;
    }

    it('links it: platform id, slug and the platform status and edition are set; the source stays BACKFILL; same row, same id', async () => {
      const { service, db } = withBackfilledSchool();
      const id = db.tenants.rows[0].id;
      const r = await service.upsert(body());
      expect(r).toMatchObject({ created: false, changed: true, tenant: { id, platformTenantId: T1 } });
      expect(db.tenants.rows).toHaveLength(1);
      expect(db.tenants.rows[0]).toMatchObject({ platform_tenant_id: T1, slug: 'edunet', source: 'BACKFILL', edition: 'COACHING', status: 'TRIAL' });
    });

    it('linking twice changes nothing the second time', async () => {
      const { service } = withBackfilledSchool();
      await service.upsert(body());
      expect((await service.upsert(body())).changed).toBe(false);
    });

    it('links a branch the ERP knew by code only, instead of creating a second one', async () => {
      const { service, db } = withBackfilledSchool();
      const tenantId = db.tenants.rows[0].id;
      db.branches.create({ tenant_id: tenantId, name: 'Old main', code: 'MAIN' });
      const r = await service.upsert(body({ branches: [branch()] }));
      expect(db.branches.rows).toHaveLength(1);
      expect(db.branches.rows[0]).toMatchObject({ platform_branch_id: B1, name: 'Main branch', code: 'MAIN' });
      expect(r.branches[0]).toMatchObject({ created: false, changed: true });
    });
  });

  describe('conflicts (409, and nothing is half-applied)', () => {
    it('an institute already linked to a DIFFERENT platform tenant', async () => {
      const { service, db } = setup();
      await service.upsert(body());
      await expect(service.upsert(body({ platformTenantId: T2 }))).rejects.toBeInstanceOf(ConflictException);
      expect(db.tenants.rows).toHaveLength(1);
      expect(db.tenants.rows[0].platform_tenant_id).toBe(T1);
    });

    it('a platform tenant that is already registered under a different institute id', async () => {
      const { service } = setup();
      await service.upsert(body());
      await expect(service.upsert(body({ instituteId: 'another' }))).rejects.toThrow(/already registered as institute "edunet"/);
    });

    it('a slug never changes once set', async () => {
      const { service, db } = setup();
      await service.upsert(body());
      await expect(service.upsert(body({ slug: 'renamed', name: 'Other' }))).rejects.toBeInstanceOf(ConflictException);
      expect(db.tenants.rows[0]).toMatchObject({ slug: 'edunet', name: 'EduNet' });
    });

    it('a slug already used by another tenant', async () => {
      const { service } = setup();
      await service.upsert(body());
      await expect(service.upsert(body({ platformTenantId: T2, instituteId: 'second', slug: 'edunet', branches: [] }))).rejects.toBeInstanceOf(ConflictException);
    });

    it('a platform branch that belongs to another tenant', async () => {
      const { service } = setup();
      await service.upsert(body());
      await expect(service.upsert(body({ platformTenantId: T2, instituteId: 'second', slug: 'second', branches: [branch()] }))).rejects.toThrow(/belongs to another tenant/);
    });

    it('a branch code already used by a different platform branch of the same tenant', async () => {
      const { service, db } = setup();
      await service.upsert(body());
      await expect(service.upsert(body({ branches: [branch({ platformBranchId: B3, code: 'MAIN' })] }))).rejects.toBeInstanceOf(ConflictException);
      expect(db.branches.rows).toHaveLength(2);
    });

    it('re-coding a branch to a code another branch of the tenant holds', async () => {
      const { service } = setup();
      await service.upsert(body());
      await expect(service.upsert(body({ branches: [branch({ code: 'CITY' })] }))).rejects.toBeInstanceOf(ConflictException);
    });

    it('a failure in a later branch rolls the whole call back, including the tenant change and earlier branches', async () => {
      const { service, db } = setup();
      await service.upsert(body({ branches: [branch()] }));
      const before = JSON.stringify([db.tenants.rows, db.branches.rows]);
      await expect(
        service.upsert(body({ name: 'Changed', branches: [branch({ name: 'Changed too' }), branch({ platformBranchId: B2, code: 'MAIN' })] })),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(JSON.stringify([db.tenants.rows, db.branches.rows])).toBe(before);
    });

    it('does not drop the cache after a failed call', async () => {
      const { service, invalidate } = setup();
      await service.upsert(body());
      invalidate.mockClear();
      await expect(service.upsert(body({ platformTenantId: T2 }))).rejects.toBeInstanceOf(ConflictException);
      expect(invalidate).not.toHaveBeenCalled();
    });
  });

  it('a concurrent duplicate create (unique index) becomes a 409 telling the caller to retry, not a 500', async () => {
    const { service, db } = setup();
    const create = db.erpTenant.create;
    db.erpTenant.create = async (args) => {
      await create({ data: { ...args.data } }); // the "other" request wins the race...
      return create(args); // ...and ours then hits the unique index
    };
    await expect(service.upsert(body())).rejects.toThrow(/retry/);
  });
});

describe('B10 institute code and GSTIN from the platform', () => {
  it('a NEW institute gets its code and GSTIN, and its yearly documents start with the code', async () => {
    const { service, db } = setup();
    const r = await service.upsert(body({ instituteId: 'tc2', slug: 'test-coaching-two', code: 'TC2', gstin: '21ABCDE1234F1Z5' }));
    expect(r.created).toBe(true);
    expect(db.tenants.rows[0]).toMatchObject({ code: 'TC2', gstin: '21ABCDE1234F1Z5' });
    expect(r.documentPrefixes).toContain('SP_SALES_INVOICE');
    expect(db.formats.get('tc2|SP_PURCHASE_ORDER')).toEqual({ prefix: 'TC2', width: 5 });
    // a GST invoice number stays within 16 characters: TC2/2026-27/0001 (4 digits)
    expect(db.formats.get('tc2|SP_SALES_INVOICE')).toEqual({ prefix: 'TC2', width: 4 });
    expect([...db.formats.keys()].some((k) => k.endsWith('|SP_VENDOR'))).toBe(false); // a code that never resets has no prefix
  });

  it('the same call again changes nothing (no second format, nothing changed)', async () => {
    const { service, db } = setup();
    await service.upsert(body({ code: 'TC2', gstin: '21ABCDE1234F1Z5' }));
    const formats = db.formats.size;
    const again = await service.upsert(body({ code: 'TC2', gstin: '21ABCDE1234F1Z5' }));
    expect(again).toMatchObject({ created: false, changed: false });
    expect(again.documentPrefixes).toBeUndefined();
    expect(db.formats.size).toBe(formats);
  });

  it('an EXISTING institute that gets a code later keeps its numbering (data-safety rule); the code and GSTIN are stored', async () => {
    const { service, db } = setup();
    await service.upsert(body());
    const r = await service.upsert(body({ code: 'EDN', gstin: '27ABCDE1234F1Z5' }));
    expect(r.changed).toBe(true);
    expect(db.tenants.rows[0]).toMatchObject({ code: 'EDN', gstin: '27ABCDE1234F1Z5' });
    expect(db.formats.size).toBe(0);
  });

  it('a code never changes once set (409); the GSTIN follows the platform', async () => {
    const { service, db } = setup();
    await service.upsert(body({ code: 'TC2' }));
    await expect(service.upsert(body({ code: 'TC3' }))).rejects.toBeInstanceOf(ConflictException);
    await service.upsert(body({ code: 'TC2', gstin: '21ABCDE1234F1Z5' }));
    expect(db.tenants.rows[0].gstin).toBe('21ABCDE1234F1Z5');
  });

  it('a body without code or GSTIN (every existing caller) behaves exactly as before', async () => {
    const { service, db } = setup();
    const r = await service.upsert(body());
    expect(r).not.toHaveProperty('documentPrefixes');
    expect(db.tenants.rows[0].code).toBeUndefined();
    expect(db.formats.size).toBe(0);
  });
});
