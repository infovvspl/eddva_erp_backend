import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppModule } from '../app.module';
import { collectRoutes, formatRoute, unguardedRoutes } from './testing/unguarded-routes';

// The ERP's PDF service imports puppeteer, which is ESM-only and not needed to read route metadata.
jest.mock('puppeteer', () => ({ __esModule: true, default: {} }));

const README = readFileSync(join(__dirname, 'README.md'), 'utf8').replace(/\r/g, '');
const documented = (README.match(/<!-- open-routes:start -->\n([\s\S]*?)\n<!-- open-routes:end -->/)?.[1] ?? '')
  .split('\n')
  .filter(Boolean);

/**
 * The tenant check skips every request that has no authenticated user. Which routes those are is a deliberate choice that
 * is written down in README.md; this test keeps the README and the real route table from drifting apart.
 */
describe('routes with no authenticated user (skipped by the tenant check)', () => {
  const routes = collectRoutes(AppModule);
  const open = unguardedRoutes(routes);

  it('reads the whole route table (more than a thousand routes, every module)', () => {
    expect(routes.length).toBeGreaterThan(1000);
    expect(new Set(routes.map((r) => r.controller)).size).toBeGreaterThan(150);
  });

  it('the README lists exactly the routes that have no guard (a new public route must be added there on purpose)', () => {
    const actual = open.map(formatRoute);
    expect(documented.filter((l) => !actual.includes(l))).toEqual([]); // documented but no longer open
    expect(actual.filter((l) => !documented.includes(l))).toEqual([]); // open but not documented
    expect(actual).toEqual(documented); // and in the same order
  });

  it('every open route is a login, an SSO exchange, a token-in-the-query lookup, a public page, ingest, or the root', () => {
    for (const r of open) {
      const deliberate = /\/auth\/(login|sso|teacher-sso|me|set-password)$/.test(r.path) || /\/public\//.test(r.path) || /\/kiosk\//.test(r.path) || /\/tracking\/ingest\//.test(r.path) || /\/telephony\/webhook$/.test(r.path) || r.path === '/';
      expect({ route: `${r.method} ${r.path}`, deliberate }).toEqual({ route: `${r.method} ${r.path}`, deliberate: true });
    }
  });

  it('the main logins and every SSO exchange are on the list (they cannot carry a user: nobody is logged in yet)', () => {
    const paths = open.map((r) => `${r.method} ${r.path}`);
    expect(paths).toContain('POST /api/auth/login');
    expect(paths).toContain('POST /api/front-office/auth/login');
    expect(paths).toContain('GET /api/admission/auth/sso');
    expect(paths).toContain('GET /api/library/auth/sso');
  });

  it('the new internal endpoint is guarded (by its service key), so it is not an open route', () => {
    const route = routes.find((r) => r.path === '/internal/platform/tenants' && r.method === 'POST');
    expect(route?.guards).toEqual(['PlatformServiceKeyGuard']);
    expect(open.map((r) => r.path)).not.toContain('/internal/platform/tenants');
  });

  it('every guard in use is one of the known kinds: a new kind forces a decision on whether it authenticates', () => {
    const known = /(JwtGuard|PermissionsGuard|ViewOnlyGuard|DeviceGuard)$|^(JwtAuthGuard|StaffSelfServiceGuard|PlatformServiceKeyGuard|LmsGpsServiceKeyGuard|LmsFiguresKeyGuard|PlatformTokenGuard|SuperAdminGuard|PlatformOrLegacyGuardMixin_\d+)$/;
    const unknown = [...new Set(routes.flatMap((r) => r.guards))].filter((g) => !known.test(g));
    expect(unknown).toEqual([]);
  });

  it('every route that a module auth guard protects is behind one of the 13 JWT guards or the core guard', () => {
    const authenticating = /(JwtGuard)$|^(JwtAuthGuard|PlatformTokenGuard|SuperAdminGuard|PlatformOrLegacyGuardMixin_\d+)$/;
    const noAuthGuard = routes.filter((r) => r.guards.length > 0 && !r.guards.some((g) => authenticating.test(g)) && !r.guards.includes('PlatformServiceKeyGuard') && !r.guards.includes('BiometricDeviceGuard') && !r.guards.includes('LmsGpsServiceKeyGuard') && !r.guards.includes('LmsFiguresKeyGuard')); // LMS branch figures: its own key, totals only (owner's decision, 4 Dec 2026) // the LMS, by its own key; the institute comes from the platform tenant it names, never from a signed-in user // a biometric device is authenticated by its own key, for its own institute only
    // Anything guarded but not by a JWT guard would carry no user for the tenant check to read.
    expect(noAuthGuard.map((r) => `${r.method} ${r.path} [${r.guards.join(', ')}]`)).toEqual([]);
  });
});
