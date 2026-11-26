import { ModuleLicenceConfigError, loadModuleLicenceConfig } from './module-licence.config';

const LMS = { LMS_BASE_URL: 'http://lms.example.test/', INTERNAL_API_KEY: 'internal-key' };

describe('loadModuleLicenceConfig', () => {
  it('is off by default: no LMS settings are read, nothing to warn about', () => {
    expect(loadModuleLicenceConfig({})).toEqual({ mode: 'off', lms: null, warnings: [] });
    expect(loadModuleLicenceConfig({ ERP_MODULE_LICENCE: 'off', ...LMS }).lms).toBeNull();
    expect(loadModuleLicenceConfig({ ERP_MODULE_LICENCE: '  ' }).mode).toBe('off');
  });

  it.each(['log', 'enforce', 'LOG', ' Enforce '])('mode %p with the LMS configured: on, the trailing slash of the URL is dropped', (mode) => {
    const c = loadModuleLicenceConfig({ ERP_MODULE_LICENCE: mode, ...LMS });
    expect(c.mode).toBe(mode.trim().toLowerCase());
    expect(c.lms).toEqual({ baseUrl: 'http://lms.example.test', key: 'internal-key' });
    expect(c.warnings).toEqual([]);
  });

  it.each(['true', 'on', 'yes', 'enforced', '1'])('a mode that is not off, log or enforce (%p) stops start-up: a typo must never mean "off"', (mode) => {
    expect(() => loadModuleLicenceConfig({ ERP_MODULE_LICENCE: mode, ...LMS })).toThrow(ModuleLicenceConfigError);
  });

  it.each([
    ['both missing', {}],
    ['URL missing', { INTERNAL_API_KEY: 'k' }],
    ['key missing', { LMS_BASE_URL: 'http://lms.example.test' }],
    ['blank values', { LMS_BASE_URL: ' ', INTERNAL_API_KEY: ' ' }],
  ])('enforce without the LMS configured refuses to start (%s)', (_n, env) => {
    expect(() => loadModuleLicenceConfig({ ERP_MODULE_LICENCE: 'enforce', ...env })).toThrow(/enforce needs/);
  });

  it('enforce with an LMS address that is not a URL refuses to start', () => {
    expect(() => loadModuleLicenceConfig({ ERP_MODULE_LICENCE: 'enforce', LMS_BASE_URL: 'not a url', INTERNAL_API_KEY: 'k' })).toThrow(/not a valid URL/);
  });

  it('log without the LMS configured starts, and says that old-style logins cannot be checked', () => {
    const c = loadModuleLicenceConfig({ ERP_MODULE_LICENCE: 'log' });
    expect(c.mode).toBe('log');
    expect(c.lms).toBeNull();
    expect(c.warnings).toHaveLength(1);
    expect(c.warnings[0]).toMatch(/LMS_BASE_URL and INTERNAL_API_KEY/);
  });
});
