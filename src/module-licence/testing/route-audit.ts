import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { PERMISSION_MODULES } from '../../platform-auth/contract/permission-modules';
import { PLATFORM_PERMISSION_METADATA } from '../../platform-auth/require-platform-permission';
import type { PlatformPermissionRequirement } from '../../platform-auth/require-platform-permission';
import { collectControllers } from '../../tenancy/testing/unguarded-routes';
import { classify } from '../module-map';

type Cls = new (...args: any[]) => unknown;

export interface KeyedRoute {
  method: string;
  path: string;
  controller: string;
  /** The permission key the route declared with @RequirePlatformPermission. */
  key: string;
}

const joinPath = (...parts: string[]): string => '/' + parts.map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');

/** Every route that declared @RequirePlatformPermission (on the method, or on the whole controller), read from Nest's metadata. */
export function platformKeyedRoutes(root: Cls): KeyedRoute[] {
  const out: KeyedRoute[] = [];
  for (const controller of collectControllers(root)) {
    const base = Reflect.getMetadata(PATH_METADATA, controller);
    const bases: string[] = Array.isArray(base) ? base : [base ?? ''];
    const proto = controller.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const handler = proto[name];
      if (typeof handler !== 'function' || name === 'constructor') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler);
      if (method === undefined) continue;
      const requirement = (Reflect.getMetadata(PLATFORM_PERMISSION_METADATA, handler) ?? Reflect.getMetadata(PLATFORM_PERMISSION_METADATA, controller)) as PlatformPermissionRequirement | undefined;
      if (!requirement) continue;
      const sub = Reflect.getMetadata(PATH_METADATA, handler);
      for (const b of bases) {
        for (const s of Array.isArray(sub) ? sub : [sub ?? '']) {
          out.push({ method: RequestMethod[method as number] ?? String(method), path: joinPath(b, s), controller: controller.name, key: requirement.key });
        }
      }
    }
  }
  return out;
}

/**
 * A key whose module does not belong to the route's prefix would pass the permission check for one module and the licence check for
 * another: `GET /api/hostel/rooms` guarded by an `erp.library` key. Routes under an exempt prefix are not checked (they have no
 * module); a key of the always-on `platform` module fits anywhere. Returns one line per problem.
 */
export function keyModuleMismatches(routes: readonly KeyedRoute[]): string[] {
  const problems: string[] = [];
  for (const r of routes) {
    const route = classify(r.path);
    if (route.kind === 'exempt') continue;
    if (route.kind === 'unmapped') {
      problems.push(`${r.method} ${r.path} (${r.controller}) uses ${r.key} but its prefix "${route.prefix}" belongs to no module`);
      continue;
    }
    const keyModule = PERMISSION_MODULES[r.key]?.module;
    if (keyModule === undefined) {
      problems.push(`${r.method} ${r.path} (${r.controller}) uses ${r.key}, which is not in permissions.yaml`);
    } else if (keyModule !== 'platform' && !route.rule.modules.includes(keyModule)) {
      problems.push(`${r.method} ${r.path} (${r.controller}) uses ${r.key} (module ${keyModule}) but the route is in ${route.rule.modules.join(' / ')}`);
    }
  }
  return problems;
}

export { joinPath };
