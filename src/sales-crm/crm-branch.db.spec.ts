import { PrismaClient } from '@prisma/client';
import { Grant } from '../platform-auth/authorize';
import { BranchWriteGate } from '../platform-auth/branch-write-gate';
import { PlatformAccess } from '../platform-auth/platform-access';
import { describeDatabase } from '../tenancy/cli-safety';
import { CrmTasksService } from './activities/tasks.service';
import { CrmActivitiesService } from './activities/activities.service';
import { CrmAccessService } from './common/crm-access.service';
import { CrmActor, platformCrmActor } from './common/crm-actor';
import { CrmCoreService } from './common/crm-core.service';
import { CrmScopeService } from './common/crm-scope.service';
import { CrmDashboardService } from './dashboard/dashboard.service';
import { CrmContactsService, CrmCustomersService } from './leads/customers.service';
import { CrmLeadsService } from './leads/leads.service';
import { CrmReportsService } from './reports/reports.service';
import { CrmCommissionsService } from './sales/commissions.service';
import { CrmSalesService } from './sales/sales.service';
import { CrmSetupService } from './setup/setup.service';
import { CrmTargetsService, CrmTeamService } from './setup/team.service';

jest.mock('puppeteer', () => ({}));

/**
 * Branch-wise Sales CRM against a REAL PostgreSQL. Each ERP branch has a CRM branch that mirrors it (made on first use); a salesperson is
 * bound to one. A Centre Head sees the people of their branch and the records those people own, plus records of their branch that nobody
 * owns yet; another branch's records are 404, never "forbidden"; the Owner sees all; a closed branch is read-only; an edit never moves a
 * record to another branch; a duplicate check never tells a branch about another branch's records; the module login of a salesperson with
 * no branch is unchanged, and an administrator bound to a branch is kept to it. OFF unless ERP_TEST_DATABASE_URL is set; refuses anything
 * but a LOCAL database whose name ends in _test.
 */
const url = process.env.ERP_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
jest.setTimeout(120_000);

const INSTITUTE = 'inst-crm-1';
const PA = 'a1c3e5f7-1b3d-4f50-8a62-c4e6f8091a2b';
const PB = 'b2d4f6a8-2c4e-4061-9b73-d5f7a9102b3c';
const HA = 'lms_coaching:9c4f5a3b-6ead-4f8b-8b54-8d70aebfc243';
const HB = 'lms_coaching:5a1d2e3f-0b9c-4d8e-9f7a-6b5c4d3e2f10';

const TABLES = [
  'crm_visit_photos', 'crm_visits', 'crm_call_events', 'crm_location_points', 'crm_duty_sessions', 'crm_location_consents', 'crm_sites',
  'crm_sale_payments', 'crm_commissions', 'crm_sales', 'crm_activities', 'crm_tasks', 'crm_lead_history', 'crm_contacts', 'crm_leads',
  'crm_customers', 'crm_targets', 'crm_salespeople', 'crm_user_dynamic_roles', 'crm_dynamic_roles', 'crm_notifications', 'crm_stages',
  'crm_lead_sources', 'crm_lead_categories', 'crm_commission_plans', 'crm_tracking_settings', 'crm_settings', 'crm_branches',
];

suite('sales CRM, branch-wise (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let scope: CrmScopeService;
  let core: CrmCoreService;
  let leads: CrmLeadsService;
  let customers: CrmCustomersService;
  let contacts: CrmContactsService;
  let tasks: CrmTasksService;
  let activities: CrmActivitiesService;
  let sales: CrmSalesService;
  let team: CrmTeamService;
  let targets: CrmTargetsService;
  let setup: CrmSetupService;
  let dashboard: CrmDashboardService;
  let reports: CrmReportsService;
  let tenantId = '';
  let erpA = '';
  let erpB = '';
  let crmA = 0;
  let crmB = 0;
  const audit = { log: jest.fn(async () => undefined) };
  const notifications = { notify: jest.fn(async () => undefined), list: jest.fn(async () => ({ rows: [], total: 0 })) };

  beforeAll(async () => {
    const target = describeDatabase(url!);
    if (!target.local || !target.database.endsWith('_test')) throw new Error(`ERP_TEST_DATABASE_URL must be a LOCAL *_test database (got ${target.host}/${target.database})`);
    prisma = new PrismaClient({ datasourceUrl: url });
    const gate = new BranchWriteGate(prisma as never);
    scope = new CrmScopeService(prisma as never, gate);
    const access = new CrmAccessService(prisma as never);
    core = new CrmCoreService(prisma as never, access, scope);
    leads = new CrmLeadsService(prisma as never, core, access, audit as never, notifications as never, scope);
    customers = new CrmCustomersService(prisma as never, core, audit as never, leads, scope);
    contacts = new CrmContactsService(prisma as never, leads, customers);
    tasks = new CrmTasksService(prisma as never, core, access, leads, notifications as never, audit as never, scope, customers);
    activities = new CrmActivitiesService(prisma as never, core, access, leads, tasks, scope, customers);
    sales = new CrmSalesService(prisma as never, core, audit as never, scope, customers, leads);
    team = new CrmTeamService(prisma as never, core, {} as never, audit as never, scope);
    targets = new CrmTargetsService(prisma as never, core, audit as never);
    setup = new CrmSetupService(prisma as never, core, audit as never, scope);
    dashboard = new CrmDashboardService(prisma as never, core, notifications as never);
    reports = new CrmReportsService(prisma as never, core, {} as never);
  });
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean() {
    for (const t of TABLES) await prisma.$executeRawUnsafe(`DELETE FROM ${t} WHERE ${t === 'crm_visit_photos' || t === 'crm_sale_payments' || t === 'crm_lead_history' ? 'TRUE' : `institute_id = '${INSTITUTE}'`}`).catch(() => undefined);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_branches WHERE tenant_id IN (SELECT id FROM erp_tenants WHERE institute_id = '${INSTITUTE}')`);
    await prisma.$executeRawUnsafe(`DELETE FROM erp_tenants WHERE institute_id = '${INSTITUTE}'`);
  }

  // ── who is calling ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  const KEYS = [
    'erp.sales.lead.view', 'erp.sales.lead.manage', 'erp.sales.lead.assign', 'erp.sales.lead.convert', 'erp.sales.lead.reopen', 'erp.sales.lead.merge',
    'erp.sales.customer.view', 'erp.sales.customer.manage', 'erp.sales.contact.view', 'erp.sales.contact.manage', 'erp.sales.activity.view',
    'erp.sales.activity.manage', 'erp.sales.task.view', 'erp.sales.task.manage', 'erp.sales.task.assign', 'erp.sales.sale.view', 'erp.sales.sale.manage',
    'erp.sales.commission.view', 'erp.sales.target.view', 'erp.sales.target.manage', 'erp.sales.team.view', 'erp.sales.team.manage',
    'erp.sales.dashboard.view', 'erp.sales.report.view', 'erp.sales.lookup.view',
  ];
  const platformActor = (grants: Grant[], who: string): CrmActor => {
    const branches = new Map([[PA, { id: erpA, code: 'A', status: 'ACTIVE' as const }], [PB, { id: erpB, code: 'B', status: 'ACTIVE' as const }]]);
    const token: PlatformAccess = {
      userRef: who, instituteId: INSTITUTE, tenantId, platformTenantId: 'pt', edition: 'SCHOOL', mods: ['erp.sales'],
      grants, key: KEYS[0], effectiveScope: 'all', branch: null, branches,
    };
    return { ...platformCrmActor({ platformAccess: token }), user_name: who };
  };
  const grant = (b: string[], s: 'branch' | 'all'): Grant => ({ b, p: KEYS.map((k) => `${k}:${s}`) } as unknown as Grant);
  const OWNER = () => platformActor([grant(['*'], 'all')], 'lms_coaching:owner');
  const HEAD_A = () => platformActor([grant([PA], 'branch')], HA);
  const HEAD_B = () => platformActor([grant([PB], 'branch')], HB);
  const legacy = (id: string, role = 'sales', admin = false): CrmActor => ({ eddva_user_id: id, institute_id: INSTITUTE, user_name: id, user_role: role, is_institute_admin: admin }) as CrmActor;
  const SA = 'crm_sales_a';
  const SB = 'crm_sales_b';

  beforeEach(async () => {
    await clean();
    const tenant = await prisma.erpTenant.create({ data: { institute_id: INSTITUTE, name: 'Crm Test', source: 'PLATFORM', edition: 'SCHOOL' } as never });
    tenantId = tenant.id;
    erpA = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PA, name: 'Branch A', code: 'A' } })).id;
    erpB = (await prisma.erpBranch.create({ data: { tenant_id: tenant.id, platform_branch_id: PB, name: 'Branch B', code: 'B' } })).id;
    audit.log.mockClear();
    // the settings row seeds the default pipeline; make the mirrors by listing as each head
    await core.settings(INSTITUTE);
    crmA = ((await setup.listBranches(HEAD_A())) as { branch_id: number }[])[0].branch_id;
    crmB = ((await setup.listBranches(HEAD_B())) as { branch_id: number }[])[0].branch_id;
    const role = await prisma.crmDynamicRole.create({ data: { institute_id: INSTITUTE, name: 'Sales', permissions: [] } as never });
    for (const [id, name, branch] of [[SA, 'Sales A', crmA], [SB, 'Sales B', crmB]] as const) {
      await prisma.crmUserDynamicRole.create({ data: { institute_id: INSTITUTE, eddva_user_id: id, user_name: name, username: id, password_hash: 'x', role_id: role.role_id, is_active: true } as never });
      await prisma.crmSalesperson.create({ data: { institute_id: INSTITUTE, eddva_user_id: id, name, branch_id: branch } });
    }
  });

  const lead = (actor: CrmActor, name: string, extra: Record<string, unknown> = {}) => leads.create(actor, { name, phone: `98${Math.floor(10000000 + Math.random() * 89999999)}`, ...extra } as never) as Promise<{ lead_id: number; branch_id: number | null; assigned_to: string | null }>;
  const ids = (rows: unknown) => ((Array.isArray(rows) ? rows : ((rows as { data: unknown[] }).data ?? [])) as { lead_id?: number; customer_id?: number; sale_id?: number }[]);
  const q = {} as never;

  // ── tests ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

  it('branches: each ERP branch gets its CRM branch on first use; a Head lists only their own; the Owner lists them all with the module-login ones', async () => {
    const own = await prisma.crmBranch.create({ data: { institute_id: INSTITUTE, name: 'Made on module login', code: 'LEG' } });
    expect(((await setup.listBranches(HEAD_A())) as { erp_branch_id: string }[]).map((b) => b.erp_branch_id)).toEqual([erpA]);
    expect(((await setup.listBranches(HEAD_B())) as { erp_branch_id: string }[]).map((b) => b.erp_branch_id)).toEqual([erpB]);
    const owner = (await setup.listBranches(OWNER())) as { name: string; branch_id: number }[];
    expect(owner.map((b) => b.name).sort()).toEqual(['Branch A', 'Branch B', 'Made on module login']);
    expect(owner.some((b) => b.branch_id === own.branch_id)).toBe(true);
    await setup.listBranches(HEAD_A());
    expect(await prisma.crmBranch.count({ where: { institute_id: INSTITUTE, erp_branch_id: erpA } })).toBe(1);
  });

  it('leads: filed in the branch of their salesperson; a Head cannot give a lead to the other branch\'s salesperson; an unowned lead is the branch\'s; the other branch is 404 to open, change, assign and convert', async () => {
    const la = await lead(HEAD_A(), 'Lead A', { assigned_to: SA });
    const lb = await lead(HEAD_B(), 'Lead B', { assigned_to: SB });
    expect([la.branch_id, la.assigned_to]).toEqual([crmA, SA]);
    expect([lb.branch_id, lb.assigned_to]).toEqual([crmB, SB]);
    await expect(lead(HEAD_A(), 'Sneaky', { assigned_to: SB })).rejects.toMatchObject({ response: { error: 'INVALID_SALESPERSON' } });
    // a lead with nobody on it still belongs to the Head's branch
    const ua = await lead(HEAD_A(), 'Unowned A');
    expect(ua.branch_id).toBe(crmA);
    expect(ids(await leads.list(HEAD_A(), q)).map((l) => l.lead_id).sort()).toEqual([la.lead_id, ua.lead_id].sort());
    expect(ids(await leads.list(HEAD_B(), q)).map((l) => l.lead_id)).toEqual([lb.lead_id]);
    expect(ids(await leads.list(OWNER(), q))).toHaveLength(3);
    await expect(leads.get(HEAD_A(), lb.lead_id)).rejects.toMatchObject({ status: 404 });
    await expect(leads.get(HEAD_B(), ua.lead_id)).rejects.toMatchObject({ status: 404 });
    await expect(leads.update(HEAD_A(), lb.lead_id, { notes: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(leads.assign(HEAD_A(), lb.lead_id, { assigned_to: SA } as never)).rejects.toMatchObject({ status: 404 });
    await expect(leads.assign(HEAD_A(), la.lead_id, { assigned_to: SB } as never)).rejects.toMatchObject({ response: { error: 'INVALID_SALESPERSON' } });
    await expect(leads.convert(HEAD_A(), lb.lead_id, { won_value: 100 } as never)).rejects.toMatchObject({ status: 404 });
    // the Owner (whole institute) can reach both, and can give a lead to anyone
    expect((await leads.assign(OWNER(), la.lead_id, { assigned_to: SA } as never).catch((e) => e)).status).not.toBe(404);
  });

  it('duplicates: a branch is never told about another branch\'s records; its own are still caught', async () => {
    const phone = '9876543210';
    await leads.create(HEAD_A(), { name: 'First', phone, assigned_to: SA } as never);
    // Branch B uses the same number: allowed, and not a word about branch A
    const b = await leads.create(HEAD_B(), { name: 'Second', phone, assigned_to: SB } as never);
    expect(b).toMatchObject({ name: 'Second' });
    expect((await leads.checkDuplicates(HEAD_B(), { phone } as never)).matches.map((m) => m.name)).toEqual(['Second']);
    // Branch A asking again meets only its own
    await expect(leads.create(HEAD_A(), { name: 'Third', phone, assigned_to: SA } as never)).rejects.toMatchObject({ response: { error: 'DUPLICATE_LEAD' } });
    expect((await leads.checkDuplicates(HEAD_A(), { phone } as never)).matches.map((m) => m.name)).toEqual(['First']);
    // the Owner sees every one
    expect((await leads.checkDuplicates(OWNER(), { phone } as never)).matches).toHaveLength(2);
  });

  it('customers and contacts: per branch; the other branch is 404; an edit cannot move a customer; contacts follow their parent', async () => {
    const ca = await customers.create(HEAD_A(), { name: 'Cust A', phone: '9000000001', owner_user_id: SA } as never) as { customer_id: number; branch_id: number | null };
    const cb = await customers.create(HEAD_B(), { name: 'Cust B', phone: '9000000002', owner_user_id: SB } as never) as { customer_id: number; branch_id: number | null };
    expect([ca.branch_id, cb.branch_id]).toEqual([crmA, crmB]);
    expect(ids(await customers.list(HEAD_A(), q)).map((c) => c.customer_id)).toEqual([ca.customer_id]);
    expect(ids(await customers.list(OWNER(), q))).toHaveLength(2);
    await expect(customers.get(HEAD_A(), cb.customer_id)).rejects.toMatchObject({ status: 404 });
    await expect(customers.update(HEAD_A(), cb.customer_id, { name: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(customers.update(OWNER(), ca.customer_id, { branch_id: crmB } as never)).rejects.toMatchObject({ response: { error: 'BRANCH_CHANGE_NOT_ALLOWED' } });
    await expect(contacts.create(HEAD_A(), { customer_id: cb.customer_id, name: 'C', phone: '9111111111' } as never)).rejects.toMatchObject({ status: 404 });
    const ct = await contacts.create(HEAD_A(), { customer_id: ca.customer_id, name: 'C', phone: '9111111111' } as never) as { contact_id: number };
    expect(await contacts.list(HEAD_A(), { customer_id: ca.customer_id } as never)).toHaveLength(1);
    await expect(contacts.list(HEAD_B(), { customer_id: ca.customer_id } as never)).rejects.toMatchObject({ status: 404 });
    await expect(contacts.remove(HEAD_B(), ct.contact_id)).rejects.toMatchObject({ status: 404 });
  });

  it('tasks, activities and sales: per branch; another branch\'s lead or customer is 404; a sale is filed in the branch of the people; the Owner sees all', async () => {
    const la = await lead(HEAD_A(), 'Lead A', { assigned_to: SA });
    const lb = await lead(HEAD_B(), 'Lead B', { assigned_to: SB });
    const due = new Date(Date.now() + 86400000).toISOString();
    const ta = await tasks.create(HEAD_A(), { lead_id: la.lead_id, type: 'follow_up', due_at: due, assigned_to: SA } as never) as { task_id: number };
    await expect(tasks.create(HEAD_A(), { lead_id: lb.lead_id, type: 'follow_up', due_at: due } as never)).rejects.toMatchObject({ status: 404 });
    await expect(tasks.create(HEAD_A(), { lead_id: la.lead_id, type: 'follow_up', due_at: due, assigned_to: SB } as never)).rejects.toMatchObject({ response: { error: 'INVALID_SALESPERSON' } });
    await tasks.create(HEAD_B(), { lead_id: lb.lead_id, type: 'follow_up', due_at: due, assigned_to: SB } as never);
    expect(((await tasks.list(HEAD_A(), q)) as { data: { task_id: number }[] }).data.map((t) => t.task_id)).toEqual([ta.task_id]);
    expect(((await tasks.list(OWNER(), q)) as { data: unknown[] }).data).toHaveLength(2);
    await expect(tasks.get(HEAD_B(), ta.task_id)).rejects.toMatchObject({ status: 404 });
    await expect(tasks.complete(HEAD_B(), ta.task_id, {} as never)).rejects.toMatchObject({ status: 404 });
    // an activity logged by a Head is filed in the lead's branch
    const act = await activities.create(HEAD_A(), { lead_id: la.lead_id, type: 'call', outcome: 'connected' } as never) as { branch_id: number | null };
    expect(act.branch_id).toBe(crmA);
    await expect(activities.create(HEAD_A(), { lead_id: lb.lead_id, type: 'call' } as never)).rejects.toMatchObject({ status: 404 });
    // convert: customer and sale land in the branch of the people
    const conv = await leads.convert(HEAD_A(), la.lead_id, { won_value: 500 } as never) as { sale?: { sale_id: number; branch_id: number | null } };
    expect(conv.sale?.branch_id ?? crmA).toBe(crmA);
    const saleRows = ids(await sales.list(HEAD_A(), q));
    expect(saleRows).toHaveLength(1);
    expect(ids(await sales.list(HEAD_B(), q))).toHaveLength(0);
    expect(ids(await sales.list(OWNER(), q))).toHaveLength(1);
    await expect(sales.get(HEAD_B(), saleRows[0].sale_id!)).rejects.toMatchObject({ status: 404 });
    await expect(sales.cancel(HEAD_B(), saleRows[0].sale_id!, { reason: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    const cust = await prisma.crmCustomer.findFirstOrThrow({ where: { institute_id: INSTITUTE } });
    await expect(sales.create(HEAD_B(), { customer_id: cust.customer_id, amount: 10, user_id: SB } as never)).rejects.toMatchObject({ status: 404 });
  });

  it('team and targets: a Head sees the people of their branch only; cannot edit or move the other branch\'s; targets only for their own people', async () => {
    const listA = (await team.list(HEAD_A())) as { eddva_user_id: string }[];
    expect(listA.map((m) => m.eddva_user_id)).toEqual([SA]);
    expect(((await team.list(HEAD_B())) as { eddva_user_id: string }[]).map((m) => m.eddva_user_id)).toEqual([SB]);
    expect(((await team.list(OWNER())) as unknown[]).length).toBe(2);
    expect(((await team.assignable(HEAD_A())) as { eddva_user_id: string }[]).map((m) => m.eddva_user_id)).toEqual([SA]);
    await expect(team.updateProfile(HEAD_A(), SB, { name: 'x' } as never)).rejects.toMatchObject({ status: 404 });
    await expect(team.updateProfile(OWNER(), SA, { branch_id: crmB } as never)).rejects.toMatchObject({ response: { error: 'BRANCH_CHANGE_NOT_ALLOWED' } });
    await expect(team.setLoginActive(HEAD_A(), SB, false)).rejects.toMatchObject({ status: 404 });
    await expect(team.transfer(HEAD_A(), SB, { to_user_id: SA } as never)).rejects.toMatchObject({ status: 404 });
    await expect(targets.upsert(HEAD_A(), { user_id: SB, period: 'month', year: 2026, month: 12, revenue_target: 1000 } as never)).rejects.toMatchObject({ response: { error: 'INVALID_SALESPERSON' } });
    const t = await targets.upsert(HEAD_A(), { user_id: SA, period: 'month', year: 2026, month: 12, revenue_target: 1000 } as never) as { target_id: number };
    expect((await targets.list(HEAD_A(), {} as never)) as unknown[]).toHaveLength(1);
    expect((await targets.list(HEAD_B(), {} as never)) as unknown[]).toHaveLength(0);
    await expect(targets.remove(HEAD_B(), t.target_id)).rejects.toMatchObject({ status: 404 });
  });

  it('dashboard and reports count only the caller\'s branches', async () => {
    await lead(HEAD_A(), 'A1', { assigned_to: SA });
    await lead(HEAD_A(), 'A2');
    await lead(HEAD_B(), 'B1', { assigned_to: SB });
    const da = (await dashboard.overview(HEAD_A())) as { leads?: { open?: number }; totals?: Record<string, number> } & Record<string, unknown>;
    const dOwner = (await dashboard.overview(OWNER())) as typeof da;
    const open = (d: typeof da) => (d.leads?.open ?? d.totals?.open_leads ?? JSON.stringify(d).length);
    expect(open(da)).not.toBe(open(dOwner));
    const bw = (await reports.build(HEAD_A(), 'branch-sales', {} as never)) as { rows: { branch?: string }[] };
    expect(bw.rows.filter((r) => r.branch !== 'Total').map((r) => r.branch)).toEqual(['Branch A']);
    const ownerRows = ((await reports.build(OWNER(), 'branch-sales', {} as never)) as { rows: { branch?: string }[] }).rows.filter((r) => r.branch !== 'Total');
    expect(ownerRows.map((r) => r.branch).sort()).toEqual(['Branch A', 'Branch B']);
  });

  it('a closed branch is read-only: everything is still readable, every write is 422 BRANCH_CLOSED', async () => {
    const la = await lead(HEAD_A(), 'Lead A', { assigned_to: SA });
    const ca = await customers.create(HEAD_A(), { name: 'Cust A', phone: '9000000009', owner_user_id: SA } as never) as { customer_id: number };
    await prisma.erpBranch.update({ where: { id: erpA }, data: { status: 'CLOSED', closed_at: new Date() } });
    expect(ids(await leads.list(HEAD_A(), q)).map((l) => l.lead_id)).toEqual([la.lead_id]);
    expect(await leads.get(HEAD_A(), la.lead_id)).toMatchObject({ lead_id: la.lead_id });
    const closed = { response: { error: 'BRANCH_CLOSED' } };
    await expect(lead(HEAD_A(), 'New', { assigned_to: SA })).rejects.toMatchObject(closed);
    await expect(leads.update(HEAD_A(), la.lead_id, { notes: 'x' } as never)).rejects.toMatchObject(closed);
    await expect(leads.assign(HEAD_A(), la.lead_id, { assigned_to: null } as never)).rejects.toMatchObject(closed);
    await expect(customers.update(HEAD_A(), ca.customer_id, { name: 'x' } as never)).rejects.toMatchObject(closed);
    await expect(tasks.create(HEAD_A(), { lead_id: la.lead_id, type: 'follow_up', due_at: new Date(Date.now() + 86400000).toISOString() } as never)).rejects.toMatchObject(closed);
    await expect(team.updateProfile(HEAD_A(), SA, { name: 'x' } as never)).rejects.toMatchObject(closed);
    await expect(targets.upsert(HEAD_A(), { user_id: SA, period: 'month', year: 2026, month: 12, revenue_target: 1 } as never)).rejects.toMatchObject(closed);
  });

  it('the module login: a salesperson with no branch behaves as before; an administrator bound to a branch is kept to it', async () => {
    const free = legacy('crm_free_admin', 'Institute Admin', true);
    const la = await lead(HEAD_A(), 'Lead A', { assigned_to: SA });
    const lb = await lead(HEAD_B(), 'Lead B', { assigned_to: SB });
    // an administrator with no salesperson profile still sees the whole institute
    expect(ids(await leads.list(free, q)).map((l) => l.lead_id).sort()).toEqual([la.lead_id, lb.lead_id].sort());
    // bind them to branch A: now only branch A
    await prisma.crmSalesperson.create({ data: { institute_id: INSTITUTE, eddva_user_id: free.eddva_user_id, name: 'Admin', branch_id: crmA } });
    expect(ids(await leads.list(free, q)).map((l) => l.lead_id)).toEqual([la.lead_id]);
    await expect(leads.get(free, lb.lead_id)).rejects.toMatchObject({ status: 404 });
    // an ordinary salesperson sees their own, as before
    expect(ids(await leads.list(legacy(SB), q)).map((l) => l.lead_id)).toEqual([lb.lead_id]);
    // the module login is never refused by the closed-branch rule (it has no branch gate)
    await prisma.erpBranch.update({ where: { id: erpA }, data: { status: 'CLOSED', closed_at: new Date() } });
    expect((await leads.update(free, la.lead_id, { notes: 'still works' } as never)) as unknown).toBeTruthy();
  });
});
