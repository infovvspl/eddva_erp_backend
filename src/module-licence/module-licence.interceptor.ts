import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NestInterceptor,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SyncedModulesService } from '../platform-auth/synced-modules.service';
import { Observable } from 'rxjs';
import { identityOf } from '../tenancy/request-institute';
import { PLATFORM_ACCESS_PROPERTY } from '../platform-auth/platform-access';
import type { PlatformAccess } from '../platform-auth/platform-access';
import { LmsModuleCatalogue } from './lms-module-catalogue.service';
import { MODULE_LICENCE_CONFIG } from './module-licence.config';
import type { ModuleLicenceConfig } from './module-licence.config';
import { LicenceVerdict, decideLicence } from './module-licence.decision';
import { moduleName } from './module-map';

const SUMMARY_EVERY_MS = 5 * 60_000;
const WARN_EVERY_MS = 60_000;

/** Everything counted since the last summary, by "<what>|<institute or platform>|<module>". */
export interface LicenceSummary {
  /** Requests that `enforce` would refuse (or did). */
  denied: Record<string, number>;
  /** Old-style requests for modules the LMS catalogue does not list: not gated, counted so the schools that use them are known. */
  unlistedUsage: Record<string, number>;
  /** Requests answered from a list up to 24 hours old because the LMS could not be reached. */
  staleList: Record<string, number>;
}

/**
 * The module licence check: a request may reach a module's route only if the institute has bought the module.
 *
 *   old-style login (the 13 module logins and the core login)   the LMS list of the institute's modules, by the module's path
 *   platform token                                              the token's `mods`
 *
 * It is an interceptor, not a guard, on purpose: a global guard runs BEFORE each controller's own guards, so no user is identified
 * yet; an interceptor runs after every guard and reads the user the guard verified (the same way the tenant check does), with no
 * change to any controller. It is registered after the tenant check, so a suspended institute is told so first.
 *
 *   off      returns at once: no lookup, nothing changes (default).
 *   log      decides everything and enforces nothing: what `enforce` would refuse is counted and logged (once a minute per
 *            institute, module and reason), with a summary every 5 minutes.
 *   enforce  403 MODULE_NOT_LICENSED; 503 MODULE_CHECK_UNAVAILABLE when the module list cannot be had at all.
 *
 * Skipped on purpose: routes that belong to no module (login and SSO among them: nobody is signed in yet), and users with no
 * institute (the services refuse those themselves).
 */
@Injectable()
export class ModuleLicenceInterceptor implements NestInterceptor, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ModuleLicenceInterceptor.name);
  private readonly denied = new Map<string, number>();
  private readonly unlisted = new Map<string, number>();
  private readonly staleList = new Map<string, number>();
  private readonly lastWarned = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  now: () => number = () => Date.now();

  constructor(
    @Inject(MODULE_LICENCE_CONFIG) private readonly config: ModuleLicenceConfig,
    private readonly catalogue: LmsModuleCatalogue,
    @Optional() private readonly synced?: SyncedModulesService,
  ) {}

  onModuleInit(): void {
    if (this.config.mode === 'off') return;
    this.logger.log(`module licence check is ${this.config.mode.toUpperCase()}`);
    for (const w of this.config.warnings) this.logger.warn(w);
    this.timer = setInterval(() => this.logSummary(), SUMMARY_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (this.config.mode === 'off' || context.getType() !== 'http') return next.handle();

    const request = context.switchToHttp().getRequest();
    const platform = request?.[PLATFORM_ACCESS_PROPERTY] as PlatformAccess | undefined;
    const identity = identityOf(request);
    const path: string = request?.route?.path ?? request?.path ?? request?.url ?? '';

    const verdict = await decideLicence({
      path,
      platformMods: platform?.mods,
      identityPresent: identity !== null,
      instituteId: platform?.instituteId ?? identity?.instituteId ?? null,
      enabledPaths: (instituteId) => this.catalogue.enabledPaths(instituteId),
      syncedModules: this.synced ? (instituteId) => this.synced!.forInstitute(instituteId) : undefined,
    });

    const who = platform?.instituteId ?? identity?.instituteId ?? (platform ? 'platform' : 'anonymous');
    if (verdict.allow) {
      this.recordAllowed(verdict, who, request, path);
      return next.handle();
    }

    this.recordDenied(verdict, who, `${request?.method ?? '?'} ${path}`);
    if (this.config.mode === 'log') return next.handle();

    if (verdict.reason === 'unavailable') {
      throw new ServiceUnavailableException({ message: 'The module licence check is temporarily unavailable.', error: 'MODULE_CHECK_UNAVAILABLE' });
    }
    throw new ForbiddenException({
      message: verdict.module ? `This institute does not have the ${moduleName(verdict.module)} module.` : 'This route is not part of a licensed module.',
      error: 'MODULE_NOT_LICENSED',
    });
  }

  private recordAllowed(verdict: Extract<LicenceVerdict, { allow: true }>, who: string, request: { method?: string }, path: string): void {
    if (verdict.via === 'legacy-unlisted') this.bump(this.unlisted, `legacy-unlisted|${who}|${verdict.module}`);
    if (verdict.staleListAgeMs !== undefined) {
      this.bump(this.staleList, `stale-list|${who}|${verdict.module}`);
      this.warnOnce(`stale|${who}`, `module list for institute "${who}" is ${Math.round(verdict.staleListAgeMs / 60_000)} minutes old: the LMS cannot be reached (${request?.method ?? '?'} ${path})`);
    }
  }

  private recordDenied(verdict: Extract<LicenceVerdict, { allow: false }>, who: string, route: string): void {
    const key = `${verdict.reason}|${who}|${verdict.module ?? '-'}`;
    this.bump(this.denied, key);
    const verb = this.config.mode === 'log' ? 'WOULD DENY' : 'DENIED';
    this.warnOnce(key, `module licence ${verb}: ${verdict.reason} for institute "${who}" on module ${verdict.module ?? '-'} (${route})`);
  }

  private bump(map: Map<string, number>, key: string): void {
    map.set(key, (map.get(key) ?? 0) + 1);
  }

  private warnOnce(key: string, message: string): void {
    const last = this.lastWarned.get(key) ?? 0;
    if (this.now() - last < WARN_EVERY_MS) return;
    this.lastWarned.set(key, this.now());
    this.logger.warn(message);
  }

  /** Totals since the last summary; resets them. Logged every 5 minutes, and callable from tests. */
  logSummary(): LicenceSummary {
    const dump = (m: Map<string, number>): Record<string, number> => Object.fromEntries(m);
    const summary: LicenceSummary = { denied: dump(this.denied), unlistedUsage: dump(this.unlisted), staleList: dump(this.staleList) };
    const line = (title: string, rec: Record<string, number>) => `${title}: ${Object.entries(rec).map(([k, n]) => `${k.split('|').join(' ')}=${n}`).join(', ')}`;
    const parts: string[] = [];
    if (this.denied.size > 0) parts.push(line(this.config.mode === 'log' ? 'would be refused' : 'refused', summary.denied));
    if (this.unlisted.size > 0) parts.push(line('not gated (module not in the LMS catalogue)', summary.unlistedUsage));
    if (this.staleList.size > 0) parts.push(line('answered from an old list', summary.staleList));
    if (parts.length > 0) this.logger.warn(`module licence summary (${this.config.mode}): ${parts.join('; ')}`);
    this.denied.clear();
    this.unlisted.clear();
    this.staleList.clear();
    return summary;
  }
}
