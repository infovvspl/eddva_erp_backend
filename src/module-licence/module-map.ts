import { ERP_MODULES } from '../platform-auth/contract/erp-modules';

/**
 * Which ERP module a request belongs to. The URL PREFIX decides, not the Nest module that declares the controller (admission
 * controllers are declared in StudentFeesModule and HostelModule, and every module's dashboard in DashboardModule), so the
 * licence follows what the caller sees. A test reads the real route table and fails if any route is neither mapped nor exempt,
 * so a new controller cannot ship without a decision.
 *
 * The module keys and the path the LMS catalogue stores for each come from the contract (modules.yaml, copied into
 * platform-auth/contract/erp-modules.ts).
 */
export interface PrefixRule {
  /** `api/<segment>`. */
  prefix: string;
  /**
   * The modules a request under this prefix may belong to. A platform token needs ANY of them in `mods`. The FIRST is the module
   * an old-style login is checked against (through its legacy path in the LMS list).
   */
  modules: readonly string[];
}

export const PREFIX_RULES: readonly PrefixRule[] = [
  { prefix: 'api/front-office', modules: ['erp.front_office'] },
  // The lead pipeline (erp.sales) is built on the admission tables and will live under this prefix.
  { prefix: 'api/admission', modules: ['erp.admission', 'erp.sales'] },
  { prefix: 'api/sales-purchase', modules: ['erp.procurement'] },
  { prefix: 'api/accounts', modules: ['erp.accounts'] },
  { prefix: 'api/hostel', modules: ['erp.hostel'] },
  { prefix: 'api/transport', modules: ['erp.transport'] },
  { prefix: 'api/library', modules: ['erp.library'] },
  { prefix: 'api/inventory', modules: ['erp.inventory'] },
  { prefix: 'api/canteen', modules: ['erp.canteen'] },
  { prefix: 'api/sports', modules: ['erp.sports'] },
  { prefix: 'api/alumni', modules: ['erp.alumni'] },
  { prefix: 'api/staff', modules: ['erp.hr'] },
  { prefix: 'api/student-fees', modules: ['erp.fees'] },
  { prefix: 'api/attendance', modules: ['erp.attendance'] },
  { prefix: 'api/sales-crm', modules: ['erp.sales'] },
];

/**
 * Routes that belong to no module: not licence-gated. Each is listed in README.md with its reason, and a test compares the list
 * with the real route table.
 */
/**
 * Modules that are not in the contract (modules.yaml) yet, so the platform cannot license them: each is reachable only through its
 * own module login. They are exempt as whole prefixes (hundreds of routes, listed in the README by prefix, not one by one). When the
 * contract lists a module, move its prefix to PREFIX_RULES.
 */
export const UNCONTRACTED_PREFIXES: readonly string[] = [];

export const EXEMPT_PREFIXES: readonly string[] = [
  'api/auth', // core login and profile
  'api/dashboard', // cross-module summary of what the signed-in user already reached
  'api/users', // core ERP users
  'api/platform', // the platform-token sample endpoint (its permission key carries its own module check)
  'audit-logs', // core audit trail
  'erp-modules', // the navigation list itself
  'api/erp-modules', // the same list, as the ERP web calls it (E7)
  'internal', // service-key endpoints, no end user
  ...UNCONTRACTED_PREFIXES,
  '', // GET / (health greeting)
];

/**
 * Modules the LMS catalogue does NOT list (school_erp_modules, seed-erp-modules.ts): a module that is not in the catalogue cannot be
 * switched off there, so an old-style request for it is NOT licence-gated (it would be refused for every school). Platform tokens
 * are not affected: they always need the module in `mods`.
 *
 * To gate one: add its path to the LMS catalogue, assign it to the schools that use it, check with ERP_MODULE_LICENCE=log that no
 * school would be refused, then DELETE ITS LINE here. Backlog: docs/development-plan.md, WP3c follow-up.
 */
export const UNLISTED_IN_LMS_CATALOGUE: ReadonlySet<string> = new Set([
  'erp.hr', // /staff
  'erp.fees', // /student-fees
  'erp.attendance', // /attendance
  'erp.sales', // /sales-crm
]);

/** `api/hostel/rooms/:id` -> `api/hostel`; `/erp-modules/enabled` -> `erp-modules`; `/` -> ``. */
export function prefixOf(path: string): string {
  const segments = path.split('?')[0].split('/').filter(Boolean);
  if (segments.length === 0) return '';
  if (segments[0] === 'api') return segments.length > 1 ? `api/${segments[1]}` : 'api';
  return segments[0];
}

export type RouteClass = { kind: 'gated'; rule: PrefixRule } | { kind: 'exempt' } | { kind: 'unmapped'; prefix: string };

export function classify(path: string): RouteClass {
  const prefix = prefixOf(path);
  const rule = PREFIX_RULES.find((r) => r.prefix === prefix);
  if (rule) return { kind: 'gated', rule };
  if (EXEMPT_PREFIXES.includes(prefix)) return { kind: 'exempt' };
  return { kind: 'unmapped', prefix };
}

/** The path the LMS catalogue stores for a module (`/hostel`), or null for a module with none (erp.sales). */
export const legacyPathOf = (moduleKey: string): string | null => ERP_MODULES[moduleKey]?.legacyPath ?? null;

export const moduleName = (moduleKey: string): string => ERP_MODULES[moduleKey]?.name ?? moduleKey;
