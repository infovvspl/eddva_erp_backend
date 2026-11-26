import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { SyncedModulesService } from '../platform-auth/synced-modules.service';
import { legacyPathOf } from '../module-licence/module-map';
import { LmsModuleCatalogue } from '../module-licence/lms-module-catalogue.service';
import { MODULE_LICENCE_CONFIG } from '../module-licence/module-licence.config';
import type { ModuleLicenceConfig } from '../module-licence/module-licence.config';

const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Asks the LMS which ERP modules (by path, e.g. '/canteen') a given
 * institute has enabled, so the ERP app's own nav reflects what a super
 * admin toggled in the LMS instead of always showing every module.
 * Same LMS_BASE_URL / INTERNAL_API_KEY channel as staff/alumni/admission
 * lms-sync — the LMS exposes one internal API for all of these.
 */
@Injectable()
export class ErpModulesService {
  private readonly logger = new Logger(ErpModulesService.name);

  constructor(
    @Inject(MODULE_LICENCE_CONFIG) private readonly licence: ModuleLicenceConfig,
    private readonly catalogue: LmsModuleCatalogue,
    @Optional() private readonly synced?: SyncedModulesService,
  ) {}

  private config() {
    const baseUrl = process.env.LMS_BASE_URL?.replace(/\/+$/, '');
    const key = process.env.INTERNAL_API_KEY;
    return baseUrl && key ? { baseUrl, key } : null;
  }

  /**
   * Returns null (meaning "no restriction, show everything") when the LMS
   * integration isn't configured or the call fails — an institute with no
   * module catalogue configured in the LMS should not lose its ERP access
   * because of an infrastructure hiccup.
   */
  async getEnabledModulePaths(instituteId: string | null): Promise<string[] | null> {
    // An institute the platform has synced: its menu follows the platform (the single module master), as the licence check does.
    if (instituteId && this.synced) {
      const synced = await this.synced.forInstitute(instituteId).catch(() => null);
      if (synced) return [...synced].map((m) => legacyPathOf(m)).filter((p): p is string => !!p);
    }
    // With the module licence check on (ERP_MODULE_LICENCE=log|enforce) the navigation reads the SAME cached list the check uses, and
    // keeps its own rule: no list means null ("not restricted", show everything). With it off, nothing below changes.
    if (this.licence.mode !== 'off') {
      if (!instituteId) return null;
      try {
        return [...(await this.catalogue.enabledPaths(instituteId)).paths];
      } catch {
        return null;
      }
    }

    const cfg = this.config();
    if (!cfg || !instituteId) return null;

    try {
      const res = await fetch(
        `${cfg.baseUrl}/internal/erp/modules?instituteId=${encodeURIComponent(instituteId)}`,
        {
          headers: { 'x-internal-key': cfg.key },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
      if (!res.ok) throw new Error(`LMS ${res.status}: ${res.statusText}`);
      const body: any = await res.json().catch(() => ({}));
      const paths = body?.data;
      return Array.isArray(paths) ? paths : null;
    } catch (err) {
      this.logger.warn(`Enabled-modules lookup failed for institute ${instituteId}: ${(err as Error).message}`);
      return null;
    }
  }
}
