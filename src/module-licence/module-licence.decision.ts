import type { CatalogueResult } from './lms-module-catalogue.service';
import { ModuleCatalogueUnavailableError } from './lms-module-catalogue.service';
import { UNLISTED_IN_LMS_CATALOGUE, classify, legacyPathOf } from './module-map';

/** What the licence check decided for one request. */
export type LicenceVerdict =
  | {
      allow: true;
      /**
       * exempt           a route that belongs to no module
       * platform         a platform token whose `mods` include a module of the route
       * legacy           an old-style login whose institute has the module in the LMS list
       * legacy-unlisted  an old-style login for a module the LMS catalogue does not list (erp.hr, erp.fees): not gated, counted
       * no-identity      nobody is signed in (login, SSO, public routes): there is no institute to check
       * no-institute     a signed-in user with no institute (the services refuse those themselves)
       */
      via: 'exempt' | 'synced' | 'platform' | 'legacy' | 'legacy-unlisted' | 'no-identity' | 'no-institute';
      module?: string;
      /** Set when the LMS could not be reached and a list up to 24 hours old was used. */
      staleListAgeMs?: number;
    }
  | {
      allow: false;
      /**
       * not-licensed   the institute (or the token) does not have the module: 403 MODULE_NOT_LICENSED
       * unavailable    the list of modules could not be had at all: 503 MODULE_CHECK_UNAVAILABLE
       * unmapped-route the route is neither mapped to a module nor exempt (a new controller without a decision): refused when enforcing
       */
      reason: 'not-licensed' | 'unavailable' | 'unmapped-route';
      module?: string;
    };

export interface LicenceInput {
  /** The route pattern or path of the request (`/api/hostel/rooms/:id`). */
  path: string;
  /** Present when a platform token authenticated the request: the modules it carries. */
  platformMods?: readonly string[];
  /** Whether any guard authenticated a user (an old-style login). */
  identityPresent: boolean;
  /** The institute of that user, if it has one. */
  instituteId?: string | null;
  /** The institute's enabled modules from the LMS; only called when needed. */
  enabledPaths: (instituteId: string) => Promise<CatalogueResult>;
  /**
   * The platform's synced module list for the institute (the platform is the master): a Set, or null when the institute was never
   * synced (then the old rules below apply). Optional so callers without it keep today's behaviour.
   */
  syncedModules?: (instituteId: string) => Promise<ReadonlySet<string> | null>;
}

/**
 * The rules, with no framework in them (module-licence.decision.spec.ts runs every branch):
 *   1. a route that belongs to no module is not checked; a route nobody classified is refused when enforcing;
 *   2. a platform token needs ANY module of the route in its `mods` (nothing is fetched, nothing is cached);
 *   3. an old-style login is checked against the LMS list of its institute, by the path the LMS stores for the module;
 *   4. except modules the LMS catalogue does not list, which cannot be switched off there and so are not gated for old-style logins.
 * Never allows because something could not be found out: no list is `unavailable`, not `legacy`.
 */
export async function decideLicence(input: LicenceInput): Promise<LicenceVerdict> {
  const route = classify(input.path);
  if (route.kind === 'exempt') return { allow: true, via: 'exempt' };
  if (route.kind === 'unmapped') return { allow: false, reason: 'unmapped-route' };

  const primary = route.rule.modules[0];

  // 0. The platform is the single master: an institute it has synced is decided by that copy, for platform AND old-style logins,
  //    on every request (also erp.hr / erp.fees). Reading it can only fail if the ERP's own database fails: refuse, never guess.
  if (input.syncedModules && input.instituteId && (input.platformMods || input.identityPresent)) {
    let synced: ReadonlySet<string> | null;
    try {
      synced = await input.syncedModules(input.instituteId);
    } catch {
      return { allow: false, reason: 'unavailable', module: primary };
    }
    if (synced) {
      // a platform token may use ANY module of the route (api/admission also serves erp.sales); an old-style login only ever used the
      // route's main module, so switching that module off must close the route for it
      const candidates = input.platformMods ? route.rule.modules : [primary];
      const held = candidates.find((m) => synced!.has(m));
      return held ? { allow: true, via: 'synced', module: held } : { allow: false, reason: 'not-licensed', module: primary };
    }
  }
  if (input.platformMods) {
    const held = route.rule.modules.find((m) => input.platformMods!.includes(m));
    return held ? { allow: true, via: 'platform', module: held } : { allow: false, reason: 'not-licensed', module: primary };
  }

  if (!input.identityPresent) return { allow: true, via: 'no-identity' };
  if (!input.instituteId) return { allow: true, via: 'no-institute' };

  if (UNLISTED_IN_LMS_CATALOGUE.has(primary)) return { allow: true, via: 'legacy-unlisted', module: primary };

  const legacyPath = legacyPathOf(primary);
  if (!legacyPath) return { allow: false, reason: 'unmapped-route', module: primary }; // a module with no LMS path cannot be checked: a contract gap, refuse

  let list: CatalogueResult;
  try {
    list = await input.enabledPaths(input.instituteId);
  } catch (e) {
    if (e instanceof ModuleCatalogueUnavailableError) return { allow: false, reason: 'unavailable', module: primary };
    throw e;
  }
  if (!list.paths.has(legacyPath)) return { allow: false, reason: 'not-licensed', module: primary };
  return list.source === 'stale' ? { allow: true, via: 'legacy', module: primary, staleListAgeMs: list.ageMs } : { allow: true, via: 'legacy', module: primary };
}
