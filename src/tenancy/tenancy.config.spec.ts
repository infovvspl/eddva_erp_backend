import { TenancyConfigError, loadTenancyConfig } from './tenancy.config';

const KEY = 'k'.repeat(24);

describe('loadTenancyConfig', () => {
  it('everything is OFF when nothing is set (the default)', () => {
    expect(loadTenancyConfig({})).toEqual({ tenantCheck: 'off', platformSync: false, serviceKey: null });
  });

  it.each([undefined, '', '  '])('treats ERP_TENANT_CHECK=%p as off', (v) => {
    expect(loadTenancyConfig({ ERP_TENANT_CHECK: v }).tenantCheck).toBe('off');
  });

  it.each([['off'], ['log'], ['enforce'], ['ENFORCE'], [' Log ']])('accepts ERP_TENANT_CHECK=%p', (v) => {
    expect(loadTenancyConfig({ ERP_TENANT_CHECK: v }).tenantCheck).toBe(v.trim().toLowerCase());
  });

  it.each([['enforced'], ['on'], ['true'], ['1'], ['strict']])(
    'REFUSES to start on ERP_TENANT_CHECK=%p (a typo must not quietly turn the check off)',
    (v) => {
      expect(() => loadTenancyConfig({ ERP_TENANT_CHECK: v })).toThrow(TenancyConfigError);
      expect(() => loadTenancyConfig({ ERP_TENANT_CHECK: v })).toThrow(/off, log or enforce/);
    },
  );

  it('ERP_PLATFORM_SYNC is false unless exactly true, and a value it does not understand stops start-up', () => {
    expect(loadTenancyConfig({}).platformSync).toBe(false);
    expect(loadTenancyConfig({ ERP_PLATFORM_SYNC: 'false' }).platformSync).toBe(false);
    expect(loadTenancyConfig({ ERP_PLATFORM_SYNC: 'true', PLATFORM_SERVICE_KEY: KEY }).platformSync).toBe(true);
    expect(() => loadTenancyConfig({ ERP_PLATFORM_SYNC: 'yes' })).toThrow(/true or false/);
  });

  it('ERP_PLATFORM_SYNC=true needs a service key of at least 24 characters', () => {
    expect(() => loadTenancyConfig({ ERP_PLATFORM_SYNC: 'true' })).toThrow(/PLATFORM_SERVICE_KEY/);
    expect(() => loadTenancyConfig({ ERP_PLATFORM_SYNC: 'true', PLATFORM_SERVICE_KEY: 'short' })).toThrow(/at least 24/);
  });

  it('a configured key is kept even while sync is off, and is never part of an error message', () => {
    expect(loadTenancyConfig({ PLATFORM_SERVICE_KEY: KEY }).serviceKey).toBe(KEY);
    try {
      loadTenancyConfig({ ERP_PLATFORM_SYNC: 'true', PLATFORM_SERVICE_KEY: 'topsecret' });
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('topsecret');
    }
  });
});
