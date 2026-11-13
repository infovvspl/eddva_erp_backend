import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PlatformServiceKeyGuard } from './platform-service-key.guard';
import { TenancyConfig } from './tenancy.config';

const KEY = 'a-service-key-of-24-chars-or-more';
const guard = (over: Partial<TenancyConfig> = {}) => new PlatformServiceKeyGuard({ tenantCheck: 'off', platformSync: true, serviceKey: KEY, ...over });
const ctx = (headers: Record<string, unknown>) => ({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) }) as never;

describe('PlatformServiceKeyGuard', () => {
  it('lets the right key in', () => {
    expect(guard().canActivate(ctx({ 'x-service-key': KEY }))).toBe(true);
  });

  it('the route does not exist (404) while ERP_PLATFORM_SYNC is off, whatever key is sent', () => {
    expect(() => guard({ platformSync: false }).canActivate(ctx({ 'x-service-key': KEY }))).toThrow(NotFoundException);
    expect(() => guard({ platformSync: false }).canActivate(ctx({}))).toThrow(NotFoundException);
  });

  it.each([
    ['no header', {}],
    ['a wrong key', { 'x-service-key': 'wrong-key-wrong-key-wrong-key' }],
    ['the right key with a space added', { 'x-service-key': KEY + ' ' }],
    ['an empty key', { 'x-service-key': '' }],
    ['a key in the wrong header', { 'x-internal-key': KEY }],
    ['an array of values', { 'x-service-key': [KEY, KEY] }],
    ['the authorization header', { authorization: `Bearer ${KEY}` }],
  ])('refuses %s with 401', (_name, headers) => {
    expect(() => guard().canActivate(ctx(headers))).toThrow(UnauthorizedException);
  });

  it('fails closed: with no key configured nothing gets in, not even an empty one', () => {
    expect(() => guard({ serviceKey: null }).canActivate(ctx({ 'x-service-key': '' }))).toThrow(UnauthorizedException);
    expect(() => guard({ serviceKey: null }).canActivate(ctx({ 'x-service-key': 'anything' }))).toThrow(UnauthorizedException);
  });

  it('does not accept INTERNAL_API_KEY (the key the ERP uses towards the LMS)', () => {
    const before = process.env.INTERNAL_API_KEY;
    process.env.INTERNAL_API_KEY = 'the-lms-internal-key-the-lms-internal';
    try {
      expect(() => guard().canActivate(ctx({ 'x-service-key': 'the-lms-internal-key-the-lms-internal', 'x-internal-key': 'the-lms-internal-key-the-lms-internal' }))).toThrow(UnauthorizedException);
    } finally {
      if (before === undefined) delete process.env.INTERNAL_API_KEY;
      else process.env.INTERNAL_API_KEY = before;
    }
  });

  it('never puts the expected key in the error', () => {
    try {
      guard().canActivate(ctx({ 'x-service-key': 'nope' }));
    } catch (e) {
      expect(JSON.stringify((e as UnauthorizedException).getResponse())).not.toContain(KEY);
    }
  });
});
