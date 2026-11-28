import { createHash, randomBytes } from 'crypto';
import { Injectable } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CrmTrackingSetting } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { CrmAuditService } from '../common/crm-audit.service';
import { isUniqueViolation, toBool, trim } from '../common/crm-common';
import { HHMM } from './field-geo';

export const FIELD_ENTITY = {
  RULES: 'crm_tracking_rules',
  LOCATION: 'crm_location',
  VISIT: 'crm_visit',
  SITE: 'crm_site',
} as const;

/** How long after the fact a phone may still upload what it recorded offline. */
export const MAX_OFFLINE_DAYS = 7;
/** Small allowance for a phone clock running ahead. */
export const CLOCK_SKEW_MS = 5 * 60000;

export class UpdateTrackingRulesDto {
  @IsOptional()
  @Matches(HHMM, { message: 'hours_start must be HH:MM' })
  hours_start?: string;
  @IsOptional()
  @Matches(HHMM, { message: 'hours_end must be HH:MM' })
  hours_end?: string;
  @IsOptional() @IsInt() @Min(25) @Max(5000) default_radius_m?: number;
  @IsOptional() @IsInt() @Min(10) @Max(1000) max_accuracy_m?: number;
  @IsOptional() @Transform(toBool) @IsBoolean() require_photo?: boolean;
  @IsOptional() @IsInt() @Min(15) @Max(600) ping_seconds?: number;
  @IsOptional() @IsInt() @Min(2) @Max(60) gap_minutes?: number;
  @IsOptional() @IsInt() @Min(2) @Max(120) live_stale_minutes?: number;
  /** Replaces the built-in consent wording; send an empty string to go back to it. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(4000)
  consent_text?: string;
}

export function defaultConsentText(r: {
  hours_start: string;
  hours_end: string;
  ping_seconds: number;
}): string {
  return [
    `While you are on duty, between ${r.hours_start} and ${r.hours_end}, this app records your phone's location about every ${r.ping_seconds} seconds while the app is open on your screen.`,
    'It also records your location when you check in to or out of a client visit, and when you attach a visit photo.',
    "Your managers and your institute's authorised administrators can see your current location, your route, your visits and your photos.",
    'You can end duty at any time. You can also withdraw this consent; recording stops as soon as you do.',
    'Records already made are kept until your institute removes them.',
  ].join(' ');
}

export const hashWebhookToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

/** Location-tracking rules, the consent wording they produce, and the telephony webhook token. */
@Injectable()
export class CrmFieldRulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: CrmAuditService,
  ) {}

  /** The institute's rules; the first use creates the row with the defaults. */
  async rules(instituteId: string): Promise<CrmTrackingSetting> {
    const where = { institute_id: instituteId };
    const found = await this.prisma.crmTrackingSetting.findUnique({ where });
    if (found) return found;
    try {
      return await this.prisma.crmTrackingSetting.create({
        data: { institute_id: instituteId },
      });
    } catch (err) {
      if (isUniqueViolation(err))
        return this.prisma.crmTrackingSetting.findUniqueOrThrow({ where });
      throw err;
    }
  }

  consentText(r: CrmTrackingSetting): string {
    return r.consent_text ?? defaultConsentText(r);
  }

  /** What may leave the server: everything except the token hash. */
  present(r: CrmTrackingSetting) {
    return {
      hours_start: r.hours_start,
      hours_end: r.hours_end,
      default_radius_m: r.default_radius_m,
      max_accuracy_m: r.max_accuracy_m,
      require_photo: r.require_photo,
      ping_seconds: r.ping_seconds,
      gap_minutes: r.gap_minutes,
      live_stale_minutes: r.live_stale_minutes,
      consent_version: r.consent_version,
      consent_text: this.consentText(r),
      consent_is_custom: r.consent_text !== null,
      telephony: {
        enabled: r.telephony_token_hash !== null,
        token_hint: r.telephony_token_hint,
        created_at: r.telephony_token_created_at,
      },
    };
  }

  async get(instituteId: string) {
    return this.present(await this.rules(instituteId));
  }

  /**
   * Anything that changes what people agreed to (the wording, the hours, how often) raises the
   * consent version: everyone on duty is taken off duty and must accept again.
   */
  async update(actor: CrmPlatformUser, dto: UpdateTrackingRulesDto) {
    const cur = await this.rules(actor.institute_id);
    const start = dto.hours_start ?? cur.hours_start;
    const end = dto.hours_end ?? cur.hours_end;
    if (start >= end) {
      throw new BusinessException(
        'INVALID_HOURS',
        'Tracking must start before it ends on the same day',
        { hours_start: start, hours_end: end },
      );
    }
    const { consent_text, ...given } = dto;
    // Fields that were not sent still exist on the DTO as `undefined`; they must not blank the current values.
    const rest = Object.fromEntries(
      Object.entries(given).filter(([, v]) => v !== undefined),
    ) as typeof given;
    const nextText =
      consent_text === undefined ? cur.consent_text : consent_text || null;
    const next = {
      ...cur,
      ...rest,
      consent_text: nextText,
    };
    const termsChanged = this.consentText(next) !== this.consentText(cur);
    const now = new Date();
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await tx.crmTrackingSetting.update({
        where: { institute_id: actor.institute_id },
        data: {
          ...rest,
          consent_text: nextText,
          ...(termsChanged ? { consent_version: { increment: 1 } } : {}),
        },
      });
      if (termsChanged) {
        const open = await tx.crmDutySession.findMany({
          where: { institute_id: actor.institute_id, ended_at: null },
          select: { session_id: true, started_at: true },
        });
        for (const s of open) {
          await tx.crmDutySession.update({
            where: { session_id: s.session_id },
            data: {
              ended_at: s.started_at > now ? s.started_at : now,
              end_reason: 'rules_changed',
            },
          });
        }
      }
      return row;
    });
    await this.audit.log(actor, {
      entityType: FIELD_ENTITY.RULES,
      entityId: String(saved.tracking_setting_id),
      action: 'update',
      metadata: {
        changed: [
          ...Object.keys(rest),
          ...(consent_text === undefined ? [] : ['consent_text']),
        ],
        consent_version: saved.consent_version,
      },
    });
    return this.present(saved);
  }

  /** Makes a new webhook token (replacing any old one). It is shown this once and never stored. */
  async createTelephonyToken(actor: CrmPlatformUser) {
    await this.rules(actor.institute_id);
    const token = `crmwh_${randomBytes(32).toString('base64url')}`;
    const saved = await this.prisma.crmTrackingSetting.update({
      where: { institute_id: actor.institute_id },
      data: {
        telephony_token_hash: hashWebhookToken(token),
        telephony_token_hint: `…${token.slice(-4)}`,
        telephony_token_created_at: new Date(),
      },
    });
    await this.audit.log(actor, {
      entityType: FIELD_ENTITY.RULES,
      entityId: String(saved.tracking_setting_id),
      action: 'telephony_token_created',
    });
    return {
      token,
      header: 'x-crm-webhook-token',
      path: '/api/sales-crm/telephony/webhook',
    };
  }

  async revokeTelephonyToken(actor: CrmPlatformUser) {
    await this.rules(actor.institute_id);
    const saved = await this.prisma.crmTrackingSetting.update({
      where: { institute_id: actor.institute_id },
      data: {
        telephony_token_hash: null,
        telephony_token_hint: null,
        telephony_token_created_at: null,
      },
    });
    await this.audit.log(actor, {
      entityType: FIELD_ENTITY.RULES,
      entityId: String(saved.tracking_setting_id),
      action: 'telephony_token_revoked',
    });
    return { revoked: true };
  }

  instituteForWebhookToken(token: string) {
    return this.prisma.crmTrackingSetting.findUnique({
      where: { telephony_token_hash: hashWebhookToken(token) },
      select: { institute_id: true },
    });
  }
}
