import { randomUUID } from 'node:crypto';

export interface FakeBranch {
  id: string;
  tenant_id: string;
  platform_branch_id: string | null;
  code: string;
  status: 'ACTIVE' | 'CLOSED';
}

export interface FakeTenant {
  id: string;
  institute_id: string;
  platform_tenant_id: string | null;
  status: 'ACTIVE' | 'TRIAL' | 'SUSPENDED';
}

/**
 * The few Prisma calls the platform guard makes (erpTenant.findUnique by platform_tenant_id with its branches, and
 * erpBranch.findUnique by id), over plain arrays. Counts the calls so a test can see what the caches saved, and can be made
 * to fail the way a database does.
 */
export class FakePlatformDb {
  tenants: FakeTenant[] = [];
  branches: FakeBranch[] = [];
  tenantQueries = 0;
  branchQueries = 0;
  failing = false;

  addTenant(t: Partial<FakeTenant> & { platform_tenant_id: string }): FakeTenant {
    const row: FakeTenant = { id: randomUUID(), institute_id: `inst-${this.tenants.length + 1}`, status: 'ACTIVE', ...t };
    this.tenants.push(row);
    return row;
  }

  addBranch(tenant: FakeTenant, b: Partial<FakeBranch> & { platform_branch_id: string | null }): FakeBranch {
    const row: FakeBranch = { id: randomUUID(), tenant_id: tenant.id, code: `B${this.branches.length + 1}`, status: 'ACTIVE', ...b };
    this.branches.push(row);
    return row;
  }

  erpTenant = {
    findUnique: async ({ where }: { where: { platform_tenant_id: string } }) => {
      this.tenantQueries += 1;
      if (this.failing) throw new Error('connection refused');
      const t = this.tenants.find((x) => x.platform_tenant_id === where.platform_tenant_id);
      return t ? { ...t, branches: this.branches.filter((b) => b.tenant_id === t.id).map((b) => ({ ...b })) } : null;
    },
  };

  erpBranch = {
    findUnique: async ({ where }: { where: { id: string } }) => {
      this.branchQueries += 1;
      if (this.failing) throw new Error('connection refused');
      const b = this.branches.find((x) => x.id === where.id);
      return b ? { status: b.status } : null;
    },
  };
}
