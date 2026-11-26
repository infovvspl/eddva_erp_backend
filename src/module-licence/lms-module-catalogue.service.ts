import { Inject, Injectable, Logger } from '@nestjs/common';
import { MODULE_LICENCE_CONFIG } from './module-licence.config';
import type { ModuleLicenceConfig } from './module-licence.config';

/** The list could not be had from the cache or from the LMS. Never allow by guessing: the caller refuses with 503. */
export class ModuleCatalogueUnavailableError extends Error {
  constructor(reason: string) {
    super(`module list unavailable: ${reason}`);
  }
}

export const CATALOGUE_TTL_MS = 5 * 60_000;
/** A list this old is still used while the LMS cannot be reached; older than this it is not trusted. */
export const CATALOGUE_STALE_MAX_MS = 24 * 60 * 60_000;
/** After a failed call, do not call the LMS again for this long (an outage must not add its timeout to every request). */
export const CATALOGUE_FAILURE_BACKOFF_MS = 10_000;
export const CATALOGUE_TIMEOUT_MS = 3_000;
export const CATALOGUE_CACHE_MAX = 5_000;

export interface CatalogueResult {
  /** The paths the institute has enabled, as the LMS stores them (`/hostel`). Empty: nothing enabled. */
  paths: ReadonlySet<string>;
  /** fresh: just fetched. cache: younger than 5 minutes. stale: the LMS could not be reached, a list up to 24 hours old is used. */
  source: 'fresh' | 'cache' | 'stale';
  /** How old the list is. */
  ageMs: number;
}

interface Entry {
  paths: ReadonlySet<string>;
  fetchedAt: number;
}

/**
 * The modules (by LMS path) an institute has enabled: the one lookup behind both the licence check and the navigation list.
 *
 *  - Cached 5 minutes per institute. Concurrent lookups of one institute share one call to the LMS.
 *  - While the LMS cannot be reached, a list up to 24 hours old is used, and that is reported (`source: 'stale'`).
 *  - With nothing usable cached, the LMS failing is ModuleCatalogueUnavailableError. It is never turned into "everything is allowed".
 *  - After a failure the LMS is left alone for 10 seconds.
 *  - An answer that is not a list of strings is a failure, not an empty list (an empty list means "nothing is enabled").
 */
@Injectable()
export class LmsModuleCatalogue {
  private readonly logger = new Logger(LmsModuleCatalogue.name);
  private readonly cache = new Map<string, Entry>();
  private readonly failures = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<Entry>>();
  /** Replaceable in tests. */
  now: () => number = () => Date.now();
  fetchImpl: typeof fetch = (input, init) => fetch(input, init);

  constructor(@Inject(MODULE_LICENCE_CONFIG) private readonly config: ModuleLicenceConfig) {}

  async enabledPaths(instituteId: string): Promise<CatalogueResult> {
    const t = this.now();
    const hit = this.cache.get(instituteId);
    if (hit && t - hit.fetchedAt < CATALOGUE_TTL_MS) return { paths: hit.paths, source: 'cache', ageMs: t - hit.fetchedAt };

    const usable = hit !== undefined && t - hit.fetchedAt < CATALOGUE_STALE_MAX_MS ? hit : undefined;
    const stale = (): CatalogueResult => ({ paths: usable!.paths, source: 'stale', ageMs: this.now() - usable!.fetchedAt });

    const failedAt = this.failures.get(instituteId);
    if (failedAt !== undefined && t - failedAt < CATALOGUE_FAILURE_BACKOFF_MS) {
      if (usable) return stale();
      throw new ModuleCatalogueUnavailableError('the LMS did not answer a moment ago');
    }

    let pending = this.inflight.get(instituteId);
    if (!pending) {
      pending = this.load(instituteId).finally(() => this.inflight.delete(instituteId));
      this.inflight.set(instituteId, pending);
    }
    try {
      const entry = await pending;
      return { paths: entry.paths, source: 'fresh', ageMs: this.now() - entry.fetchedAt };
    } catch (e) {
      if (usable) return stale();
      throw e;
    }
  }

  private async load(instituteId: string): Promise<Entry> {
    const lms = this.config.lms;
    if (!lms) throw new ModuleCatalogueUnavailableError('the LMS is not configured');
    try {
      const res = await this.fetchImpl(`${lms.baseUrl}/internal/erp/modules?instituteId=${encodeURIComponent(instituteId)}`, {
        headers: { 'x-internal-key': lms.key },
        signal: AbortSignal.timeout(CATALOGUE_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`LMS answered ${res.status}`);
      const body = (await res.json().catch(() => null)) as { data?: unknown } | null;
      const data = body?.data;
      if (!Array.isArray(data) || !data.every((p) => typeof p === 'string')) throw new Error('LMS answered with something that is not a list of module paths');
      const entry: Entry = { paths: new Set(data as string[]), fetchedAt: this.now() };
      if (this.cache.size >= CATALOGUE_CACHE_MAX && !this.cache.has(instituteId)) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.delete(instituteId); // re-insert so the map stays in age order
      this.cache.set(instituteId, entry);
      this.failures.delete(instituteId);
      return entry;
    } catch (e) {
      if (this.failures.size >= CATALOGUE_CACHE_MAX && !this.failures.has(instituteId)) {
        const oldest = this.failures.keys().next().value;
        if (oldest !== undefined) this.failures.delete(oldest);
      }
      this.failures.set(instituteId, this.now());
      const reason = (e as Error)?.message ?? String(e);
      this.logger.warn(`module list for institute "${instituteId}" could not be read: ${reason}`);
      throw new ModuleCatalogueUnavailableError(reason);
    }
  }

  /** Forget what this process knows about an institute. */
  invalidate(instituteId: string): void {
    this.cache.delete(instituteId);
    this.failures.delete(instituteId);
  }

  clear(): void {
    this.cache.clear();
    this.failures.clear();
  }
}
