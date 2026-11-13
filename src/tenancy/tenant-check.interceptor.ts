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
  ServiceUnavailableException,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { identityOf } from './request-institute';
import { TENANCY_CONFIG } from './tenancy.config';
import type { TenancyConfig } from './tenancy.config';
import { TenantRegistryService, TenantRegistryUnavailableError, TenantVerdict } from './tenant-registry.service';

export type DenyReason = 'not-registered' | 'suspended' | 'unavailable';

const SUMMARY_EVERY_MS = 5 * 60_000;
const WARN_EVERY_MS = 60_000;

/**
 * The tenant check: an authenticated request may go ahead only if its institute is in erp_tenants and not SUSPENDED
 * (ACTIVE and TRIAL are both fine). It runs after every guard, so it sees the user the guard verified, whichever of
 * the 13 auth islands (or the core guard) that was.
 *
 *   off      (default) returns at once: no query, nothing changes.
 *   log      looks up the institute and never blocks. Every request that would have been refused is counted, and
 *            logged (at most once a minute per institute and reason), with a summary every 5 minutes. This is how
 *            a deployment proves the registry is complete before switching to enforce.
 *   enforce  refuses: 403 for an institute that is not registered or suspended, 503 when the registry cannot be read
 *            and nothing is cached. It fails closed.
 *
 * Skipped on purpose: a request with no authenticated user (login, public routes, health), and an authenticated user
 * who has no institute at all (the services refuse those with requireInstituteId, as before).
 */
@Injectable()
export class TenantCheckInterceptor implements NestInterceptor, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TenantCheckInterceptor.name);
  private readonly counts = new Map<string, number>();
  private readonly lastWarned = new Map<string, number>();
  private noInstitute = 0;
  private timer: NodeJS.Timeout | undefined;
  now: () => number = () => Date.now();

  constructor(
    @Inject(TENANCY_CONFIG) private readonly config: TenancyConfig,
    private readonly registry: TenantRegistryService,
  ) {}

  onModuleInit(): void {
    if (this.config.tenantCheck === 'off') return;
    this.logger.log(`tenant check is ${this.config.tenantCheck.toUpperCase()}`);
    if (this.config.tenantCheck === 'log') {
      this.timer = setInterval(() => this.logSummary(), SUMMARY_EVERY_MS);
      this.timer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (this.config.tenantCheck === 'off' || context.getType() !== 'http') return next.handle();

    const request = context.switchToHttp().getRequest();
    const identity = identityOf(request);
    if (!identity) return next.handle(); // no authenticated user: skipped on purpose
    if (!identity.instituteId) {
      this.noInstitute += 1;
      return next.handle(); // the services refuse a user without an institute (requireInstituteId)
    }

    let denied: DenyReason | null = null;
    try {
      const verdict: TenantVerdict = await this.registry.check(identity.instituteId);
      if (verdict !== 'ok') denied = verdict;
    } catch (e) {
      if (!(e instanceof TenantRegistryUnavailableError)) throw e;
      denied = 'unavailable';
    }
    if (denied === null) return next.handle();

    const route = `${request?.method ?? '?'} ${request?.route?.path ?? request?.url ?? '?'}`;
    this.record(identity.instituteId, denied, route);
    if (this.config.tenantCheck === 'log') return next.handle();

    if (denied === 'unavailable') {
      throw new ServiceUnavailableException({ message: 'Institute check is temporarily unavailable.', error: 'TENANT_CHECK_UNAVAILABLE' });
    }
    throw new ForbiddenException({
      message: denied === 'suspended' ? 'This institute is suspended.' : 'This institute is not registered for ERP access.',
      error: denied === 'suspended' ? 'TENANT_SUSPENDED' : 'TENANT_NOT_REGISTERED',
    });
  }

  private record(instituteId: string, reason: DenyReason, route: string): void {
    const key = `${reason}|${instituteId}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    const last = this.lastWarned.get(key) ?? 0;
    if (this.now() - last < WARN_EVERY_MS) return;
    this.lastWarned.set(key, this.now());
    const verb = this.config.tenantCheck === 'log' ? 'WOULD DENY' : 'DENIED';
    this.logger.warn(`tenant check ${verb}: institute "${instituteId}" is ${reason} (${route})`);
  }

  /** Totals since the last summary; resets them. Logged every 5 minutes in log mode, and callable from tests. */
  logSummary(): { denied: Record<string, number>; noInstitute: number } {
    const denied: Record<string, number> = {};
    for (const [key, n] of this.counts) denied[key] = n;
    const result = { denied, noInstitute: this.noInstitute };
    if (this.counts.size > 0 || this.noInstitute > 0) {
      const lines = [...this.counts].map(([k, n]) => `${k.replace('|', ' ')}=${n}`).join(', ');
      this.logger.warn(
        `tenant check summary (${this.config.tenantCheck}): ${this.counts.size} institute/reason pair(s) would be refused` +
          `${lines ? ` [${lines}]` : ''}; authenticated requests without an institute: ${this.noInstitute}`,
      );
    }
    this.counts.clear();
    this.noInstitute = 0;
    return result;
  }
}
