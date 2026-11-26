import { PlatformAuthConfigError, loadPlatformAuthConfig } from './platform-auth.config';

const URL_OK = 'https://platform.example.com/.well-known/jwks.json';

describe('loadPlatformAuthConfig', () => {
  it('is off by default and ignores nothing because nothing is set', () => {
    expect(loadPlatformAuthConfig({})).toEqual({ enabled: false, jwksUrl: null, issuer: null, warnings: [] });
  });

  it('flag off: JWKS and issuer are ignored, with a warning, even when they are invalid', () => {
    const c = loadPlatformAuthConfig({ PLATFORM_JWKS_URL: 'not a url', PLATFORM_ISSUER: 'x' });
    expect(c.enabled).toBe(false);
    expect(c.jwksUrl).toBeNull();
    expect(c.issuer).toBeNull();
    expect(c.warnings).toHaveLength(1);
    expect(loadPlatformAuthConfig({ PLATFORM_TOKEN_ENABLED: 'false', PLATFORM_ISSUER: 'x' }).warnings).toHaveLength(1);
  });

  it('flag on with both values: enabled', () => {
    const c = loadPlatformAuthConfig({ PLATFORM_TOKEN_ENABLED: 'TRUE', PLATFORM_JWKS_URL: URL_OK, PLATFORM_ISSUER: 'https://platform.example.com' });
    expect(c).toMatchObject({ enabled: true, jwksUrl: URL_OK, issuer: 'https://platform.example.com' });
  });

  it.each([
    ['both missing', {}],
    ['JWKS missing', { PLATFORM_ISSUER: 'i' }],
    ['issuer missing', { PLATFORM_JWKS_URL: URL_OK }],
    ['blank values', { PLATFORM_JWKS_URL: '  ', PLATFORM_ISSUER: ' ' }],
    ['JWKS not a URL', { PLATFORM_JWKS_URL: 'nope', PLATFORM_ISSUER: 'i' }],
    ['JWKS over plain http on a real host', { PLATFORM_JWKS_URL: 'http://platform.example.com/jwks', PLATFORM_ISSUER: 'i' }],
    ['JWKS with another scheme', { PLATFORM_JWKS_URL: 'file:///etc/passwd', PLATFORM_ISSUER: 'i' }],
  ])('flag on, %s: refuses to start', (_name, env) => {
    expect(() => loadPlatformAuthConfig({ PLATFORM_TOKEN_ENABLED: 'true', ...env })).toThrow(PlatformAuthConfigError);
  });

  it.each(['http://localhost:3010/.well-known/jwks.json', 'http://127.0.0.1:3010/jwks', 'http://[::1]:3010/jwks'])('accepts http for the local address %s', (u) => {
    expect(loadPlatformAuthConfig({ PLATFORM_TOKEN_ENABLED: 'true', PLATFORM_JWKS_URL: u, PLATFORM_ISSUER: 'i' }).enabled).toBe(true);
  });

  it('a flag value that is neither true nor false is refused (no silent "off")', () => {
    expect(() => loadPlatformAuthConfig({ PLATFORM_TOKEN_ENABLED: 'yes' })).toThrow(PlatformAuthConfigError);
  });
});
