import { createHash } from 'crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { CrmAccessService } from '../common/crm-access.service';
import { CrmAuditService } from '../common/crm-audit.service';
import { PageQueryDto, isUniqueViolation, trim } from '../common/crm-common';
import { CrmCoreService, type Visibility } from '../common/crm-core.service';
import { clean } from '../common/crm-logic';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { spanRange } from '../common/crm-time.util';
import { CrmCustomersService } from '../leads/customers.service';
import { CrmLeadsService } from '../leads/leads.service';
import { CrmDutyService } from './duty.service';
import {
  LATE_SYNC_MINUTES,
  VISIT_FLAGS,
  geofence,
  impossibleTravel,
  verification,
  withFlag,
  type GeofenceStatus,
  type VisitFlag,
} from './field-geo';
import {
  CLOCK_SKEW_MS,
  CrmFieldRulesService,
  FIELD_ENTITY,
  MAX_OFFLINE_DAYS,
} from './field-rules.service';
import { CrmVisitPhotoStorage } from './visit-photo-storage.service';

const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_PHOTOS_PER_VISIT = 5;
const PHOTO_OLD_MINUTES = 60;

export class PositionDto {
  @IsNumber() @Min(-90) @Max(90) latitude: number;
  @IsNumber() @Min(-180) @Max(180) longitude: number;
  /** The phone's own estimate of its error, in metres. */
  @IsNumber() @Min(0) @Max(100000) accuracy_m: number;
}

export class CheckInDto extends PositionDto {
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() customer_id?: number;
  @IsOptional() @IsInt() task_id?: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(200) purpose?: string;
  /** Why the check-in is away from the client's saved location. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  outside_reason?: string;
  /** When it happened on the phone (default: now). */
  @IsOptional() @IsDateString() at?: string;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  client_uuid?: string;
}

export class CheckOutDto extends PositionDto {
  @IsOptional() @IsDateString() at?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(4000) notes?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60) outcome?: string;
}

export class CancelVisitDto {
  @Transform(trim) @IsString() @MaxLength(500) reason: string;
}

export class ReviewVisitDto {
  @IsIn(['accepted', 'rejected']) verdict: 'accepted' | 'rejected';
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) note?: string;
}

export class VisitPhotoDto {
  @IsOptional() @Transform(trim) @IsString() @MaxLength(200) caption?: string;
  @IsOptional() @IsDateString() captured_at?: string;
  /** The photo file's own "last modified" time, as the phone reported it. */
  @IsOptional() @IsDateString() file_modified_at?: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitude?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(100000) accuracy_m?: number;
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  client_uuid?: string;
}

const VERIFICATIONS = [
  'confirmed',
  'needs_review',
  'accepted',
  'rejected',
  'in_progress',
] as const;

export class VisitQueryDto extends PageQueryDto {
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() customer_id?: number;
  @IsOptional() @Matches(YMD) from?: string;
  @IsOptional() @Matches(YMD) to?: string;
  @IsOptional()
  @IsIn(VERIFICATIONS as readonly string[])
  verification?: (typeof VERIFICATIONS)[number];
}

export class SiteDto {
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() customer_id?: number;
  @IsNumber() @Min(-90) @Max(90) latitude: number;
  @IsNumber() @Min(-180) @Max(180) longitude: number;
  @IsOptional() @IsInt() @Min(25) @Max(5000) radius_m?: number;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(200) label?: string;
  @IsOptional()
  @IsIn(['manual', 'current_position', 'visit'])
  source?: 'manual' | 'current_position' | 'visit';
}

export class SiteQueryDto {
  @IsOptional() @IsInt() lead_id?: number;
  @IsOptional() @IsInt() customer_id?: number;
}

const VISIT_INCLUDE = {
  lead: { select: { lead_id: true, lead_no: true, name: true, phone: true } },
  customer: {
    select: { customer_id: true, customer_no: true, name: true, phone: true },
  },
  photos: {
    select: {
      photo_id: true,
      caption: true,
      mime_type: true,
      size_bytes: true,
      captured_at: true,
      latitude: true,
      longitude: true,
      created_at: true,
    },
    orderBy: { photo_id: 'asc' },
  },
} satisfies Prisma.CrmVisitInclude;

type VisitRow = Prisma.CrmVisitGetPayload<{ include: typeof VISIT_INCLUDE }>;

export function presentVisit(v: VisitRow) {
  const state = verification({
    status: v.status as 'open' | 'completed' | 'cancelled',
    geofence_status: v.geofence_status as GeofenceStatus,
    flags: v.flags,
    review_verdict: v.review_verdict as 'accepted' | 'rejected' | null,
  });
  return {
    ...v,
    name: v.lead?.name ?? v.customer?.name ?? 'Client',
    verification: v.status === 'cancelled' ? null : state,
    flag_details: v.flags.map((f) => ({
      flag: f,
      message: VISIT_FLAGS[f as VisitFlag] ?? f,
    })),
    duration_minutes: v.check_out_at
      ? Math.round((v.check_out_at.getTime() - v.check_in_at.getTime()) / 60000)
      : null,
  };
}

/**
 * Client sites (for the geofence) and GPS-stamped visits: check-in, check-out, photo proof and a
 * manager's review. A visit is evidence: the salesperson can add to it but never edit or delete it.
 */
@Injectable()
export class CrmVisitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly access: CrmAccessService,
    private readonly audit: CrmAuditService,
    private readonly leads: CrmLeadsService,
    private readonly customers: CrmCustomersService,
    private readonly duty: CrmDutyService,
    private readonly fieldRules: CrmFieldRulesService,
    private readonly storage: CrmVisitPhotoStorage,
  ) {}

  // ── Sites ─────────────────────────────────────────────────────────────────

  /** The lead or customer being pointed at — exactly one, and one the actor may see. */
  private async target(
    actor: CrmPlatformUser,
    leadId: number | undefined,
    customerId: number | undefined,
  ) {
    if (!!leadId === !!customerId) {
      throw new BusinessException(
        'INVALID_TARGET',
        'Name either a lead or a customer',
      );
    }
    if (leadId) {
      const lead = await this.leads.loadLead(actor, leadId);
      return {
        lead_id: lead.lead_id,
        customer_id: lead.customer_id,
        name: lead.name,
        archived: lead.archived_at !== null,
        isLead: true,
      };
    }
    const c = await this.customers.loadCustomer(actor, customerId as number);
    return {
      lead_id: null,
      customer_id: c.customer_id,
      name: c.name,
      archived: c.archived_at !== null,
      isLead: false,
    };
  }

  /**
   * The saved location that applies: a lead uses its own, else its customer's; a customer uses
   * its own, else the most recently set location of one of its leads.
   */
  private async siteFor(
    instituteId: string,
    leadId: number | null,
    customerId: number | null,
  ) {
    if (leadId) {
      const own = await this.prisma.crmSite.findFirst({
        where: { institute_id: instituteId, lead_id: leadId },
      });
      if (own) return own;
    }
    if (customerId) {
      const own = await this.prisma.crmSite.findFirst({
        where: { institute_id: instituteId, customer_id: customerId },
      });
      if (own) return own;
      if (!leadId) {
        return this.prisma.crmSite.findFirst({
          where: {
            institute_id: instituteId,
            lead: { customer_id: customerId },
          },
          orderBy: { updated_at: 'desc' },
        });
      }
    }
    return null;
  }

  async getSite(actor: CrmPlatformUser, q: SiteQueryDto) {
    const t = await this.target(actor, q.lead_id, q.customer_id);
    const rules = await this.fieldRules.rules(actor.institute_id);
    const site = await this.siteFor(
      actor.institute_id,
      t.isLead ? t.lead_id : null,
      t.customer_id,
    );
    return {
      site: site
        ? {
            ...site,
            effective_radius_m: site.radius_m ?? rules.default_radius_m,
          }
        : null,
      default_radius_m: rules.default_radius_m,
    };
  }

  async setSite(actor: CrmPlatformUser, dto: SiteDto) {
    const t = await this.target(actor, dto.lead_id, dto.customer_id);
    const key = t.isLead
      ? { lead_id: t.lead_id as number }
      : { customer_id: t.customer_id as number };
    const data = {
      latitude: dto.latitude,
      longitude: dto.longitude,
      radius_m: dto.radius_m ?? null,
      label: clean(dto.label),
      source: dto.source ?? 'manual',
      set_by: actor.eddva_user_id,
      set_by_name: actor.user_name,
    };
    const before = await this.prisma.crmSite.findUnique({ where: key });
    const site = await this.prisma.crmSite.upsert({
      where: key,
      create: { institute_id: actor.institute_id, ...key, ...data },
      update: data,
    });
    await this.audit.log(actor, {
      entityType: FIELD_ENTITY.SITE,
      entityId: String(site.site_id),
      action: before ? 'move' : 'set',
      metadata: {
        ...key,
        from: before
          ? {
              latitude: before.latitude,
              longitude: before.longitude,
              radius_m: before.radius_m,
            }
          : null,
        to: {
          latitude: site.latitude,
          longitude: site.longitude,
          radius_m: site.radius_m,
        },
      },
    });
    return site;
  }

  async removeSite(actor: CrmPlatformUser, siteId: number) {
    const site = await this.prisma.crmSite.findFirst({
      where: { site_id: siteId, institute_id: actor.institute_id },
    });
    if (!site) throw new NotFoundException(`Site #${siteId} not found`);
    await this.target(
      actor,
      site.lead_id ?? undefined,
      site.customer_id ?? undefined,
    );
    await this.prisma.crmSite.delete({ where: { site_id: siteId } });
    await this.audit.log(actor, {
      entityType: FIELD_ENTITY.SITE,
      entityId: String(siteId),
      action: 'delete',
    });
    return { deleted: true };
  }

  /** Saved locations of these leads, for the mobile app to estimate distance while offline. */
  async sitesForLeads(instituteId: string, leadIds: number[]) {
    if (leadIds.length === 0) return [];
    const rules = await this.fieldRules.rules(instituteId);
    const leads = await this.prisma.crmLead.findMany({
      where: { institute_id: instituteId, lead_id: { in: leadIds } },
      select: {
        lead_id: true,
        site: true,
        customer: { select: { site: true } },
      },
    });
    return leads.flatMap((l) => {
      const s = l.site ?? l.customer?.site;
      return s
        ? [
            {
              lead_id: l.lead_id,
              latitude: s.latitude,
              longitude: s.longitude,
              radius_m: s.radius_m ?? rules.default_radius_m,
            },
          ]
        : [];
    });
  }

  // ── Check-in and check-out ────────────────────────────────────────────────

  private parseWhen(raw: string | undefined): Date {
    const now = Date.now();
    const at = raw ? new Date(raw) : new Date(now);
    if (Number.isNaN(at.getTime()))
      throw new BusinessException('INVALID_DATE', 'at is not a date-time');
    if (at.getTime() > now + CLOCK_SKEW_MS)
      throw new BusinessException(
        'INVALID_DATE',
        "The time is in the future. Check the phone's clock",
      );
    if (now - at.getTime() > MAX_OFFLINE_DAYS * 86400000)
      throw new BusinessException(
        'TOO_OLD',
        `A visit older than ${MAX_OFFLINE_DAYS} days cannot be recorded`,
      );
    return at;
  }

  private isLate(at: Date): boolean {
    return Date.now() - at.getTime() > LATE_SYNC_MINUTES * 60000;
  }

  /** Is this position unreachable from the last one we have for this person? */
  private async jumped(
    instituteId: string,
    userId: string,
    at: Date,
    pos: PositionDto,
  ): Promise<boolean> {
    const since = new Date(at.getTime() - 86400000);
    const [visit, point] = await Promise.all([
      this.prisma.crmVisit.findFirst({
        where: {
          institute_id: instituteId,
          user_id: userId,
          status: 'completed',
          check_out_at: { gte: since, lte: at },
        },
        orderBy: { check_out_at: 'desc' },
      }),
      this.prisma.crmLocationPoint.findFirst({
        where: {
          institute_id: instituteId,
          user_id: userId,
          recorded_at: { gte: since, lt: at },
        },
        orderBy: { recorded_at: 'desc' },
      }),
    ]);
    const here = {
      lat: pos.latitude,
      lng: pos.longitude,
      accuracy_m: pos.accuracy_m,
      at,
    };
    const earlier = [
      visit
        ? {
            lat: visit.check_out_lat as number,
            lng: visit.check_out_lng as number,
            accuracy_m: visit.check_out_accuracy_m ?? 0,
            at: visit.check_out_at as Date,
          }
        : null,
      point
        ? {
            lat: point.latitude,
            lng: point.longitude,
            accuracy_m: point.accuracy_m,
            at: point.recorded_at,
          }
        : null,
    ];
    return earlier.some((e) => e !== null && impossibleTravel(e, here));
  }

  private async byId(visitId: number) {
    const v = await this.prisma.crmVisit.findUniqueOrThrow({
      where: { visit_id: visitId },
      include: VISIT_INCLUDE,
    });
    return presentVisit(v);
  }

  async checkIn(actor: CrmPlatformUser, dto: CheckInDto) {
    const inst = actor.institute_id;
    const me = actor.eddva_user_id;
    if (dto.client_uuid) {
      const again = await this.prisma.crmVisit.findFirst({
        where: {
          institute_id: inst,
          user_id: me,
          client_uuid: dto.client_uuid,
        },
      });
      if (again)
        return { ...(await this.byId(again.visit_id)), replayed: true };
    }
    const at = this.parseWhen(dto.at);
    const rules = await this.fieldRules.rules(inst);
    await this.duty.consentFor(inst, me, at, rules);
    const t = await this.target(actor, dto.lead_id, dto.customer_id);
    if (t.archived)
      throw new BusinessException('ARCHIVED', `${t.name} is archived`);
    if (dto.task_id) {
      const task = await this.prisma.crmTask.findFirst({
        where: { task_id: dto.task_id, institute_id: inst, assigned_to: me },
        select: { task_id: true },
      });
      if (!task) throw new NotFoundException(`Task #${dto.task_id} not found`);
    }
    const open = await this.prisma.crmVisit.findFirst({
      where: { institute_id: inst, user_id: me, status: 'open' },
    });
    if (open) throw this.alreadyCheckedIn(open.visit_id);

    const site = await this.siteFor(
      inst,
      t.isLead ? t.lead_id : null,
      t.customer_id,
    );
    const radius = site ? (site.radius_m ?? rules.default_radius_m) : null;
    const fence = geofence(
      {
        lat: dto.latitude,
        lng: dto.longitude,
        accuracy_m: dto.accuracy_m,
      },
      site
        ? {
            lat: site.latitude,
            lng: site.longitude,
            radius_m: radius as number,
          }
        : null,
      rules.max_accuracy_m,
    );
    // Doubts are recorded, never used to refuse: a refused check-in would lose the evidence.
    let flags: string[] = [];
    if (dto.accuracy_m > rules.max_accuracy_m)
      flags = withFlag(flags, 'low_accuracy');
    if (this.isLate(at)) flags = withFlag(flags, 'synced_late');
    if (await this.jumped(inst, me, at, dto))
      flags = withFlag(flags, 'impossible_travel');
    const session = await this.prisma.crmDutySession.findFirst({
      where: {
        institute_id: inst,
        user_id: me,
        started_at: { lte: at },
        OR: [{ ended_at: null }, { ended_at: { gte: at } }],
      },
      select: { session_id: true },
    });
    try {
      const created = await this.prisma.crmVisit.create({
        data: {
          institute_id: inst,
          user_id: me,
          user_name: actor.user_name,
          lead_id: t.isLead ? t.lead_id : null,
          customer_id: t.customer_id,
          task_id: dto.task_id ?? null,
          session_id: session?.session_id ?? null,
          purpose: clean(dto.purpose),
          check_in_at: at,
          check_in_lat: dto.latitude,
          check_in_lng: dto.longitude,
          check_in_accuracy_m: dto.accuracy_m,
          site_lat: site?.latitude ?? null,
          site_lng: site?.longitude ?? null,
          site_radius_m: radius,
          geofence_status: fence.status,
          check_in_distance_m: fence.distance_m,
          outside_reason: clean(dto.outside_reason),
          flags,
          client_uuid: clean(dto.client_uuid),
        },
      });
      return this.byId(created.visit_id);
    } catch (err) {
      if (isUniqueViolation(err)) {
        const other = await this.prisma.crmVisit.findFirst({
          where: { institute_id: inst, user_id: me, status: 'open' },
        });
        if (other) throw this.alreadyCheckedIn(other.visit_id);
      }
      throw err;
    }
  }

  private alreadyCheckedIn(visitId: number) {
    return new BusinessException(
      'ALREADY_CHECKED_IN',
      'Check out of your current visit first',
      { visit_id: visitId },
      409,
    );
  }

  /** `ref` is a visit id, or the `client_uuid` a phone gave a visit it recorded offline. */
  private async ownVisit(actor: CrmPlatformUser, ref: string) {
    const visit = await this.prisma.crmVisit.findFirst({
      where: {
        institute_id: actor.institute_id,
        user_id: actor.eddva_user_id,
        ...(/^\d{1,9}$/.test(ref)
          ? { visit_id: Number(ref) }
          : { client_uuid: ref }),
      },
    });
    if (!visit) throw new NotFoundException(`Visit ${ref} not found`);
    return visit;
  }

  async checkOut(actor: CrmPlatformUser, ref: string, dto: CheckOutDto) {
    const inst = actor.institute_id;
    const visit = await this.ownVisit(actor, ref);
    if (visit.status !== 'open') {
      throw new BusinessException(
        'VISIT_NOT_OPEN',
        `This visit is already ${visit.status}`,
        { status: visit.status },
        409,
      );
    }
    const at = this.parseWhen(dto.at);
    if (at < visit.check_in_at) {
      throw new BusinessException(
        'INVALID_DATE',
        'Check-out cannot be earlier than check-in',
      );
    }
    const rules = await this.fieldRules.rules(inst);
    await this.duty.consentFor(
      inst,
      actor.eddva_user_id,
      visit.check_in_at,
      rules,
    );
    const fence = geofence(
      {
        lat: dto.latitude,
        lng: dto.longitude,
        accuracy_m: dto.accuracy_m,
      },
      visit.site_lat !== null && visit.site_lng !== null
        ? {
            lat: visit.site_lat,
            lng: visit.site_lng,
            radius_m: visit.site_radius_m ?? rules.default_radius_m,
          }
        : null,
      rules.max_accuracy_m,
    );
    let flags = visit.flags;
    if (fence.status === 'outside') flags = withFlag(flags, 'checkout_outside');
    if (this.isLate(at)) flags = withFlag(flags, 'synced_late');
    const minutes = Math.round(
      (at.getTime() - visit.check_in_at.getTime()) / 60000,
    );
    if (at.getTime() - visit.check_in_at.getTime() < 2 * 60000)
      flags = withFlag(flags, 'short_visit');
    if (rules.require_photo) {
      const photos = await this.prisma.crmVisitPhoto.count({
        where: { visit_id: visit.visit_id },
      });
      if (photos === 0) flags = withFlag(flags, 'photo_missing');
    }
    const [lead, customer, profile] = await Promise.all([
      visit.lead_id
        ? this.prisma.crmLead.findUnique({
            where: { lead_id: visit.lead_id },
            select: { name: true },
          })
        : null,
      visit.customer_id
        ? this.prisma.crmCustomer.findUnique({
            where: { customer_id: visit.customer_id },
            select: { name: true },
          })
        : null,
      this.core.profileOf(inst, actor.eddva_user_id),
    ]);
    const name = lead?.name ?? customer?.name ?? 'client';
    await this.prisma.$transaction(async (tx) => {
      // Guarded on status so two check-outs at once cannot log the visit twice.
      const done = await tx.crmVisit.updateMany({
        where: { visit_id: visit.visit_id, status: 'open' },
        data: {
          status: 'completed',
          check_out_at: at,
          check_out_lat: dto.latitude,
          check_out_lng: dto.longitude,
          check_out_accuracy_m: dto.accuracy_m,
          check_out_received_at: new Date(),
          check_out_distance_m: fence.distance_m,
          notes: clean(dto.notes),
          outcome: clean(dto.outcome),
          flags,
        },
      });
      if (done.count === 0) {
        throw new BusinessException(
          'VISIT_NOT_OPEN',
          'This visit is already closed',
          undefined,
          409,
        );
      }
      // The finished visit is also a sales activity, so it counts in timelines, targets and reports.
      const activity = await tx.crmActivity.create({
        data: {
          institute_id: inst,
          lead_id: visit.lead_id,
          customer_id: visit.customer_id,
          task_id: visit.task_id,
          type: 'visit',
          subject: `Visit to ${name}`,
          notes: clean(dto.notes),
          outcome: clean(dto.outcome),
          duration_minutes: Math.min(minutes, 1440),
          location: `GPS ${visit.check_in_lat.toFixed(5)}, ${visit.check_in_lng.toFixed(5)}`,
          occurred_at: visit.check_in_at,
          user_id: actor.eddva_user_id,
          user_name: actor.user_name,
          branch_id: profile?.branch_id ?? null,
        },
      });
      await tx.crmVisit.update({
        where: { visit_id: visit.visit_id },
        data: { activity_id: activity.activity_id },
      });
      if (visit.lead_id)
        await this.core.touchLead(tx, visit.lead_id, visit.check_in_at);
    });
    return this.byId(visit.visit_id);
  }

  /** For a check-in made by mistake. The record stays, marked cancelled, with the reason. */
  async cancel(actor: CrmPlatformUser, ref: string, dto: CancelVisitDto) {
    const visit = await this.ownVisit(actor, ref);
    if (!dto.reason)
      throw new BusinessException('REASON_REQUIRED', 'Say why it is cancelled');
    const done = await this.prisma.crmVisit.updateMany({
      where: { visit_id: visit.visit_id, status: 'open' },
      data: { status: 'cancelled', cancel_reason: dto.reason },
    });
    if (done.count === 0) {
      throw new BusinessException(
        'VISIT_NOT_OPEN',
        'Only a visit in progress can be cancelled',
        undefined,
        409,
      );
    }
    await this.audit.log(actor, {
      entityType: FIELD_ENTITY.VISIT,
      entityId: String(visit.visit_id),
      action: 'cancel',
      reason: dto.reason,
    });
    return this.byId(visit.visit_id);
  }

  // ── Photos ────────────────────────────────────────────────────────────────

  async addPhoto(
    actor: CrmPlatformUser,
    ref: string,
    upload: Express.Multer.File | undefined,
    dto: VisitPhotoDto,
  ) {
    const inst = actor.institute_id;
    const visit = await this.ownVisit(actor, ref);
    if (dto.client_uuid) {
      const again = await this.prisma.crmVisitPhoto.findFirst({
        where: { institute_id: inst, client_uuid: dto.client_uuid },
      });
      if (again && again.visit_id === visit.visit_id)
        return { ...(await this.byId(visit.visit_id)), replayed: true };
    }
    const file = this.storage.check(upload);
    if (visit.status === 'cancelled') {
      throw new BusinessException('VISIT_NOT_OPEN', 'This visit was cancelled');
    }
    if (visit.review_verdict) {
      throw new BusinessException(
        'VISIT_REVIEWED',
        'This visit has been reviewed, so photos can no longer be added',
        undefined,
        409,
      );
    }
    if (
      Date.now() - visit.check_in_at.getTime() >
      MAX_OFFLINE_DAYS * 86400000
    ) {
      throw new BusinessException(
        'TOO_OLD',
        `Photos can be added for ${MAX_OFFLINE_DAYS} days after a visit`,
      );
    }
    const count = await this.prisma.crmVisitPhoto.count({
      where: { visit_id: visit.visit_id },
    });
    if (count >= MAX_PHOTOS_PER_VISIT) {
      throw new BusinessException(
        'TOO_MANY_PHOTOS',
        `A visit can have at most ${MAX_PHOTOS_PER_VISIT} photos`,
      );
    }
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const reused = await this.prisma.crmVisitPhoto.findFirst({
      where: {
        institute_id: inst,
        sha256,
        visit_id: { not: visit.visit_id },
      },
      select: { photo_id: true },
    });
    const modified = dto.file_modified_at
      ? new Date(dto.file_modified_at)
      : null;
    const relative = await this.storage.save(inst, visit.visit_id, file);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.crmVisitPhoto.create({
          data: {
            institute_id: inst,
            visit_id: visit.visit_id,
            file_path: relative,
            mime_type: file.mimetype,
            size_bytes: file.size,
            sha256,
            caption: clean(dto.caption),
            captured_at: dto.captured_at ? new Date(dto.captured_at) : null,
            file_modified_at: modified,
            latitude: dto.latitude ?? null,
            longitude: dto.longitude ?? null,
            accuracy_m: dto.accuracy_m ?? null,
            uploaded_by: actor.eddva_user_id,
            client_uuid: clean(dto.client_uuid),
          },
        });
        const current = await tx.crmVisit.findUniqueOrThrow({
          where: { visit_id: visit.visit_id },
          select: { flags: true },
        });
        let flags = withFlag(current.flags, 'photo_missing', false);
        if (reused) flags = withFlag(flags, 'photo_reused');
        if (
          modified &&
          visit.check_in_at.getTime() - modified.getTime() >
            PHOTO_OLD_MINUTES * 60000
        )
          flags = withFlag(flags, 'photo_old');
        await tx.crmVisit.update({
          where: { visit_id: visit.visit_id },
          data: { flags },
        });
      });
    } catch (err) {
      await this.storage.remove(relative); // don't orphan the file if the row failed
      throw err;
    }
    return this.byId(visit.visit_id);
  }

  async photoFile(actor: CrmPlatformUser, visitId: number, photoId: number) {
    const visit = await this.loadVisible(actor, visitId);
    const photo = await this.prisma.crmVisitPhoto.findFirst({
      where: { photo_id: photoId, visit_id: visit.visit_id },
    });
    if (!photo) throw new NotFoundException(`Photo #${photoId} not found`);
    return {
      absolutePath: this.storage.resolve(photo.file_path),
      mimeType: photo.mime_type,
    };
  }

  // ── Reading and review ────────────────────────────────────────────────────

  /** A visit by the actor's team, or on a lead / customer the actor may see. Otherwise 404. */
  private async loadVisible(actor: CrmPlatformUser, visitId: number) {
    const visit = await this.prisma.crmVisit.findFirst({
      where: { visit_id: visitId, institute_id: actor.institute_id },
      include: VISIT_INCLUDE,
    });
    const vis: Visibility = await this.core.visibility(actor);
    if (!visit || !this.core.canSee(vis, visit.user_id))
      throw new NotFoundException(`Visit #${visitId} not found`);
    return visit;
  }

  async get(actor: CrmPlatformUser, visitId: number) {
    return presentVisit(await this.loadVisible(actor, visitId));
  }

  async list(actor: CrmPlatformUser, q: VisitQueryDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const settings = await this.core.settings(actor.institute_id);
    const and: Prisma.CrmVisitWhereInput[] = [];
    const where: Prisma.CrmVisitWhereInput = {
      institute_id: actor.institute_id,
      AND: and,
    };
    const userId = q.user_id === 'me' ? actor.eddva_user_id : q.user_id;
    const ids = this.core.narrow(await this.core.visibility(actor), userId);
    if (ids) where.user_id = { in: ids };
    if (q.lead_id) where.lead_id = q.lead_id;
    if (q.customer_id) where.customer_id = q.customer_id;
    if (q.from || q.to) {
      const r = spanRange(
        q.from ?? '1970-01-01',
        q.to ?? '2999-12-31',
        settings.timezone,
      );
      where.check_in_at = { gte: r.start, lt: r.end };
    }
    if (q.q) {
      and.push({
        OR: [
          { lead: { name: { contains: q.q, mode: 'insensitive' } } },
          { customer: { name: { contains: q.q, mode: 'insensitive' } } },
        ],
      });
    }
    switch (q.verification) {
      case 'accepted':
      case 'rejected':
        and.push({ review_verdict: q.verification });
        break;
      case 'in_progress':
        and.push({ status: 'open', review_verdict: null });
        break;
      case 'confirmed':
        and.push({
          status: 'completed',
          review_verdict: null,
          geofence_status: 'inside',
          flags: { isEmpty: true },
        });
        break;
      case 'needs_review':
        and.push({
          status: 'completed',
          review_verdict: null,
          OR: [
            { geofence_status: { not: 'inside' } },
            { flags: { isEmpty: false } },
          ],
        });
        break;
    }
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.crmVisit.findMany({
        where,
        include: VISIT_INCLUDE,
        orderBy: { check_in_at: 'desc' },
        skip,
        take,
      }),
      this.prisma.crmVisit.count({ where }),
    ]);
    return {
      data: rows.map(presentVisit),
      pagination: buildMeta(total, page, limit),
    };
  }

  async openVisitOf(instituteId: string, userId: string) {
    const v = await this.prisma.crmVisit.findFirst({
      where: { institute_id: instituteId, user_id: userId, status: 'open' },
      include: VISIT_INCLUDE,
    });
    return v ? presentVisit(v) : null;
  }

  async review(actor: CrmPlatformUser, visitId: number, dto: ReviewVisitDto) {
    await this.access.assertPermission(actor, 'field_visits', 'review');
    const visit = await this.loadVisible(actor, visitId);
    if (visit.user_id === actor.eddva_user_id) {
      throw new BusinessException(
        'SELF_REVIEW',
        'You cannot review your own visit',
      );
    }
    if (visit.status !== 'completed') {
      throw new BusinessException(
        'VISIT_NOT_COMPLETED',
        'Only a finished visit can be reviewed',
      );
    }
    if (dto.verdict === 'rejected' && !dto.note) {
      throw new BusinessException(
        'REASON_REQUIRED',
        'Say why the visit is rejected',
      );
    }
    await this.prisma.crmVisit.update({
      where: { visit_id: visitId },
      data: {
        review_verdict: dto.verdict,
        review_note: clean(dto.note),
        reviewed_by: actor.eddva_user_id,
        reviewed_by_name: actor.user_name,
        reviewed_at: new Date(),
      },
    });
    await this.audit.log(actor, {
      entityType: FIELD_ENTITY.VISIT,
      entityId: String(visitId),
      action: 'review',
      newStatus: dto.verdict,
      reason: dto.note,
    });
    return this.byId(visitId);
  }
}
