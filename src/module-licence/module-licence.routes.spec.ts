import 'reflect-metadata';
import { Controller, Get, Module, Post } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppModule } from '../app.module';
import { RequirePlatformPermission } from '../platform-auth/require-platform-permission';
import { collectRoutes, formatRoute } from '../tenancy/testing/unguarded-routes';
import { EXEMPT_PREFIXES, PREFIX_RULES, UNCONTRACTED_PREFIXES, classify, prefixOf } from './module-map';
import { keyModuleMismatches, platformKeyedRoutes } from './testing/route-audit';

// The ERP's PDF service imports puppeteer, which is ESM-only and not needed to read route metadata.
jest.mock('puppeteer', () => ({ __esModule: true, default: {} }));

const README = readFileSync(join(__dirname, 'README.md'), 'utf8').replace(/\r/g, '');
const documentedExempt = (README.match(/<!-- licence-exempt:start -->\n([\s\S]*?)\n<!-- licence-exempt:end -->/)?.[1] ?? '').split('\n').filter(Boolean);

/**
 * Every route in the real route table must belong to a module or be exempt on purpose. A controller added without that decision
 * fails here (and, when enforcing, is refused at run time), so no route can quietly escape the licence check.
 */
describe('the real route table and the module licence', () => {
  const routes = collectRoutes(AppModule);
  const classified = routes.map((r) => ({ r, c: classify(r.path) }));

  it('reads the whole route table (more than a thousand routes, every module)', () => {
    expect(routes.length).toBeGreaterThan(1000);
  });

  it('every route is mapped to a module or exempt: none is left without a decision', () => {
    const unmapped = classified.filter((x) => x.c.kind === 'unmapped').map((x) => formatRoute(x.r));
    expect(unmapped).toEqual([]);
  });

  it('every one of the 13 prefixes has routes (a prefix with none is a stale rule)', () => {
    for (const rule of PREFIX_RULES) {
      expect({ prefix: rule.prefix, routes: classified.filter((x) => x.c.kind === 'gated' && x.c.rule.prefix === rule.prefix).length > 0 }).toEqual({ prefix: rule.prefix, routes: true });
    }
  });

  it('the exempt prefixes in use are exactly the declared ones (no stale entry, none missing)', () => {
    const inUse = [...new Set(classified.filter((x) => x.c.kind === 'exempt').map((x) => prefixOf(x.r.path)))].sort();
    expect(inUse).toEqual([...EXEMPT_PREFIXES].sort());
  });

  it('the exempt routes are exactly the ones listed in README.md (with the reason there): a new exempt route needs a decision', () => {
    // the uncontracted modules are exempt as whole prefixes (documented by prefix in README.md), not route by route
    const actual = classified.filter((x) => x.c.kind === 'exempt' && !UNCONTRACTED_PREFIXES.includes(prefixOf(x.r.path))).map((x) => formatRoute(x.r));
    expect(documentedExempt.length).toBeGreaterThan(0);
    expect(actual).toEqual(documentedExempt);
  });

  it('gated routes and exempt routes add up to the whole table', () => {
    const gated = classified.filter((x) => x.c.kind === 'gated').length;
    const exemptAll = classified.filter((x) => x.c.kind === 'exempt');
    expect(gated + exemptAll.length).toBe(routes.length);
    expect(gated).toBeGreaterThan(1000);
    // 16 since 23 Nov 2026: + the owner invite (service key) and the ERP set-password page (one-time link); each one is listed in README.md.
    // The uncontracted modules (whole prefixes) are counted apart.
    const exempt = exemptAll.filter((x) => !UNCONTRACTED_PREFIXES.includes(prefixOf(x.r.path))).length;
    // 4 Dec 2026, owner's decision: + the LMS branch figures (its own service key, totals only), so one more than before.
    expect(exempt).toBeLessThan(21);
  });

  it('the platform-token sample route is exempt, and only the modules wired so far (Student fees, Staff / HR, Front Office, Admission, Accounts, Transport, Hostel, Attendance, Sales CRM) accept platform tokens (WP3d wires the rest, one module at a time)', () => {
    const keyed = platformKeyedRoutes(AppModule);
    expect(keyed.map((k) => `${k.method} ${k.path} ${k.key}`)).toContain('GET /api/platform/sample/departments erp.sample.view');
    const others = keyed.filter((k) => k.path !== '/api/platform/sample/departments');
    expect(others.length).toBeGreaterThan(0);
    const wired = others.filter((k) => !/^\/api\/(student-fees|staff|front-office|admission|accounts|transport|hostel|attendance|sales-crm)\//.test(k.path));
    expect(wired.map((k) => `${k.method} ${k.path}`)).toEqual([]); // a module is added to this list on purpose, with its tests
  });

  it('every @RequirePlatformPermission key belongs to the module of its route prefix (none to check in the real table today)', () => {
    expect(keyModuleMismatches(platformKeyedRoutes(AppModule))).toEqual([]);
  });
});

describe('the permission key / prefix check itself', () => {
  @Controller('api/hostel/rooms')
  class HostelOk {
    @Get()
    @RequirePlatformPermission('platform.role.view') // an always-on platform key fits any prefix
    always() {}
  }
  @Controller('api/front-office/things')
  class FrontOfficeOk {
    @Get()
    @RequirePlatformPermission('erp.sample.view') // module erp.front_office
    ok() {}
  }
  @Controller('api/hostel/rooms')
  class HostelWrongKey {
    @Post()
    @RequirePlatformPermission('erp.sample.view') // module erp.front_office, on a hostel route
    wrong() {}
  }
  @Controller('api/brand-new/things')
  class NewPrefix {
    @Get()
    @RequirePlatformPermission('erp.sample.view')
    unmapped() {}
  }
  @Controller('api/platform/sample')
  class ExemptPrefix {
    @Get()
    @RequirePlatformPermission('erp.sample.view')
    exempt() {}
  }
  @Controller('api/library/books')
  @RequirePlatformPermission('erp.sample.view') // on the whole controller
  class ClassLevelWrong {
    @Get()
    list() {}
  }
  @Controller('api/hostel/plain')
  class NoKey {
    @Get()
    plain() {}
  }

  const rootOf = (...controllers: (new () => unknown)[]) => {
    @Module({ controllers })
    class Root {}
    return Root;
  };

  it('accepts a key of the route module, an always-on platform key, and keys under an exempt prefix', () => {
    expect(keyModuleMismatches(platformKeyedRoutes(rootOf(HostelOk, FrontOfficeOk, ExemptPrefix)))).toEqual([]);
  });

  it('finds a key whose module does not fit the route', () => {
    const problems = keyModuleMismatches(platformKeyedRoutes(rootOf(HostelWrongKey)));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/POST \/api\/hostel\/rooms .*erp\.sample\.view \(module erp\.front_office\) but the route is in erp\.hostel/);
  });

  it('finds a key on a route whose prefix belongs to no module', () => {
    expect(keyModuleMismatches(platformKeyedRoutes(rootOf(NewPrefix)))[0]).toMatch(/belongs to no module/);
  });

  it('reads a key declared on the whole controller too', () => {
    expect(keyModuleMismatches(platformKeyedRoutes(rootOf(ClassLevelWrong)))[0]).toMatch(/api\/library\/books .*module erp\.front_office.*erp\.library/);
  });

  it('ignores routes that declare no key', () => {
    expect(platformKeyedRoutes(rootOf(NoKey))).toEqual([]);
  });
});
