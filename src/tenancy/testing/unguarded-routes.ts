import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';

/**
 * Reads the REAL route table from Nest's own metadata (no text matching): every controller reachable from the root module,
 * every route in it, and the guards on the class and on the method. Nothing is instantiated and no database is needed.
 *
 * Used to find the routes that have no guard at all. Such a route has no authenticated user on its request, so the tenant
 * check skips it. The list is documented in README.md and a test compares the two, so a new public route cannot appear
 * without someone deciding it is meant to be public.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Cls = new (...args: any[]) => unknown;

export interface RouteInfo {
  method: string;
  path: string;
  controller: string;
  /** Class names of every guard on the class and on the method. */
  guards: string[];
}

function moduleClass(imported: unknown): Cls | null {
  if (typeof imported === 'function') return imported as Cls;
  if (imported && typeof imported === 'object' && 'module' in imported) return (imported as { module: Cls }).module;
  return null;
}

/** Every controller class reachable from a root module through its imports. */
export function collectControllers(root: Cls): Cls[] {
  const seen = new Set<Cls>();
  const controllers = new Set<Cls>();
  const visit = (mod: Cls): void => {
    if (seen.has(mod)) return;
    seen.add(mod);
    for (const c of (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, mod) ?? []) as Cls[]) controllers.add(c);
    // A dynamic module (ConfigModule.forRoot(...)) can carry controllers itself; the ones used here do not.
    for (const imported of (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) ?? []) as unknown[]) {
      const m = moduleClass(imported);
      if (m) visit(m);
    }
  };
  visit(root);
  return [...controllers];
}

const guardName = (g: unknown): string => (typeof g === 'function' ? g.name : ((g as object)?.constructor?.name ?? 'unknown'));
const joinPath = (...parts: string[]): string => '/' + parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');

export function collectRoutes(root: Cls): RouteInfo[] {
  const routes: RouteInfo[] = [];
  for (const controller of collectControllers(root)) {
    const base = Reflect.getMetadata(PATH_METADATA, controller);
    const bases: string[] = Array.isArray(base) ? base : [base ?? ''];
    const classGuards = ((Reflect.getMetadata(GUARDS_METADATA, controller) ?? []) as unknown[]).map(guardName);
    const proto = controller.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const handler = proto[name];
      if (typeof handler !== 'function' || name === 'constructor') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler);
      if (method === undefined) continue;
      const sub = Reflect.getMetadata(PATH_METADATA, handler);
      const subs: string[] = Array.isArray(sub) ? sub : [sub ?? ''];
      const methodGuards = ((Reflect.getMetadata(GUARDS_METADATA, handler) ?? []) as unknown[]).map(guardName);
      for (const b of bases) {
        for (const s of subs) {
          routes.push({
            method: RequestMethod[method as number] ?? String(method),
            path: joinPath(b, s),
            controller: controller.name,
            guards: [...classGuards, ...methodGuards],
          });
        }
      }
    }
  }
  return routes.sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method));
}

/** Routes with no guard at all. */
export const unguardedRoutes = (routes: readonly RouteInfo[]): RouteInfo[] => routes.filter((r) => r.guards.length === 0);

export const formatRoute = (r: RouteInfo): string => `- \`${r.method} ${r.path}\` (${r.controller})`;
