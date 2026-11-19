import { DashboardService } from './dashboard.service';

/**
 * GET /api/dashboard/summary must ask every module for the CALLER's institute. The library and sports parts used to be called
 * without one and counted every institute. The real-database proof is dashboard-tenant-scope.db.spec.ts; this runs everywhere.
 */
describe('DashboardService (all-modules summary)', () => {
  const build = () => {
    const mod = () => ({
      getSummary: jest.fn().mockResolvedValue({ ok: true }),
      summary: jest.fn().mockResolvedValue({ ok: true }),
    });
    const m = {
      accounts: mod(),
      salesPurchase: mod(),
      canteen: mod(),
      library: mod(),
      sports: mod(),
      transport: mod(),
      frontOffice: mod(),
      inventory: mod(),
      admission: mod(),
      hostel: mod(),
      alumni: mod(),
    };
    const service = new DashboardService(
      m.accounts as never,
      m.salesPurchase as never,
      m.canteen as never,
      m.library as never,
      m.sports as never,
      m.transport as never,
      m.frontOffice as never,
      m.inventory as never,
      m.admission as never,
      m.hostel as never,
      m.alumni as never,
    );
    return { service, m };
  };

  it('passes the caller institute to the library and sports summaries', async () => {
    const { service, m } = build();
    await service.getSummary({ id: 'u1', instituteId: 'inst-a' });
    expect(m.library.getSummary).toHaveBeenCalledWith('inst-a');
    expect(m.sports.getSummary).toHaveBeenCalledWith('inst-a');
  });

  it('every module summary is called with the caller institute', async () => {
    const { service, m } = build();
    await service.getSummary({ id: 'u1', instituteId: 'inst-a' });
    for (const s of [
      m.salesPurchase,
      m.canteen,
      m.library,
      m.sports,
      m.transport,
      m.frontOffice,
      m.inventory,
    ]) {
      expect(s.getSummary).toHaveBeenCalledWith('inst-a');
    }
    expect(m.admission.summary).toHaveBeenCalledWith('inst-a', {});
    expect(m.hostel.summary).toHaveBeenCalledWith('inst-a', undefined, true);
    expect(m.alumni.summary).toHaveBeenCalledWith('inst-a');
    expect(m.accounts.getSummary).toHaveBeenCalledWith(
      expect.objectContaining({ institute_id: 'inst-a' }),
    );
  });
});
