import { Injectable } from '@nestjs/common';
import { CrmDutySession, CrmTrackingSetting } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import { BusinessException } from '../common/business-exception';
import { CrmAccessService } from '../common/crm-access.service';
import { CrmAuditService } from '../common/crm-audit.service';
import { isUniqueViolation, trim } from '../common/crm-common';
import { CrmCoreService } from '../common/crm-core.service';
import {
  addDaysYmd,
  dayRange,
  localYmd,
  spanRange,
} from '../common/crm-time.util';
import {
  buildRoute,
  trackingWindow,
  verification,
  withinTrackingHours,
  type GeofenceStatus,
  type Route,
} from './field-geo';
import {
  CLOCK_SKEW_MS,
  CrmFieldRulesService,
  FIELD_ENTITY,
  MAX_OFFLINE_DAYS,
} from './field-rules.service';

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export class AcceptConsentDto {
  /** The version of the wording the person was shown. */
  @IsInt() @Min(1) version: number;
}

export class DutyStartDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(80)
  client_uuid?: string;
  /** When duty started on the phone (default: now). */
  @IsOptional() @IsDateString() started_at?: string;
}

export class DutyStopDto {
  @IsOptional() @IsDateString() ended_at?: string;
}

export class LocationPointDto {
  @IsDateString() recorded_at: string;
  @IsNumber() @Min(-90) @Max(90) latitude: number;
  @IsNumber() @Min(-180) @Max(180) longitude: number;
  @IsNumber() @Min(0) @Max(100000) accuracy_m: number;
}

export class LocationPointsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => LocationPointDto)
  points: LocationPointDto[];
}

export class RouteQueryDto {
  /** A user id or `me` (default). */
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
  @IsOptional() @Matches(YMD) date?: string;
}

export class FieldSummaryQueryDto {
  @IsOptional() @Matches(YMD) from?: string;
  @IsOptional() @Matches(YMD) to?: string;
  @IsOptional() @Transform(trim) @IsString() user_id?: string;
}

export interface FieldSummaryRow {
  date: string;
  user_id: string;
  user_name: string;
  duty_seconds: number;
  tracked_distance_m: number;
  gap_distance_m: number;
  gaps: number;
  visits: number;
  confirmed: number;
  needs_review: number;
  rejected: number;
}

const VIEW_LOG_EVERY_MS = 15 * 60000;

/**
 * Consent, "on duty" periods and the location points recorded during them, plus everything that
 * reads location back: the live view, one day's route and distance summaries.
 *
 * Two promises are enforced here, on the server: a location point is stored only if it falls
 * inside one of the person's own duty periods AND inside the institute's tracking hours; and
 * looking at somebody else's location is written to the audit log.
 */
@Injectable()
export class CrmDutyService {
  private readonly liveViewLogged = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly core: CrmCoreService,
    private readonly access: CrmAccessService,
    private readonly audit: CrmAuditService,
    private readonly fieldRules: CrmFieldRulesService,
  ) {}

  // ── Consent ───────────────────────────────────────────────────────────────

  private activeConsent(instituteId: string, userId: string) {
    return this.prisma.crmLocationConsent.findFirst({
      where: {
        institute_id: instituteId,
        user_id: userId,
        withdrawn_at: null,
      },
      orderBy: { consent_id: 'desc' },
    });
  }

  /**
   * The consent that allows recording a position taken at `at`. Something happening now needs the
   * current wording; something recorded offline earlier needs a consent that was in force then.
   */
  async consentFor(
    instituteId: string,
    userId: string,
    at: Date,
    rules: CrmTrackingSetting,
  ) {
    const consent = await this.prisma.crmLocationConsent.findFirst({
      where: {
        institute_id: instituteId,
        user_id: userId,
        accepted_at: { lte: new Date(at.getTime() + CLOCK_SKEW_MS) },
        OR: [{ withdrawn_at: null }, { withdrawn_at: { gte: at } }],
      },
      orderBy: { consent_id: 'desc' },
    });
    const isLive = Date.now() - at.getTime() <= 15 * 60000;
    if (!consent || (isLive && consent.version !== rules.consent_version)) {
      throw new BusinessException(
        'CONSENT_REQUIRED',
        'Accept the location-tracking terms first',
        { consent_version: rules.consent_version },
      );
    }
    return consent;
  }

  async acceptConsent(actor: CrmPlatformUser, dto: AcceptConsentDto) {
    const rules = await this.fieldRules.rules(actor.institute_id);
    if (dto.version !== rules.consent_version) {
      throw new BusinessException(
        'CONSENT_OUTDATED',
        'The terms changed. Read the current wording and accept it',
        { consent_version: rules.consent_version },
        409,
      );
    }
    const existing = await this.activeConsent(
      actor.institute_id,
      actor.eddva_user_id,
    );
    if (existing && existing.version === rules.consent_version) return existing;
    return this.prisma.crmLocationConsent.create({
      data: {
        institute_id: actor.institute_id,
        user_id: actor.eddva_user_id,
        user_name: actor.user_name,
        version: rules.consent_version,
        text: this.fieldRules.consentText(rules),
      },
    });
  }

  /** Withdrawing stops recording at once. What was agreed, and when, stays on record. */
  async withdrawConsent(actor: CrmPlatformUser) {
    const now = new Date();
    const open = await this.openSession(
      actor.institute_id,
      actor.eddva_user_id,
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.crmLocationConsent.updateMany({
        where: {
          institute_id: actor.institute_id,
          user_id: actor.eddva_user_id,
          withdrawn_at: null,
        },
        data: { withdrawn_at: now },
      });
      if (open) {
        await tx.crmDutySession.update({
          where: { session_id: open.session_id },
          data: {
            ended_at: open.started_at > now ? open.started_at : now,
            end_reason: 'consent_withdrawn',
          },
        });
      }
    });
    return { withdrawn: true };
  }

  // ── Duty ──────────────────────────────────────────────────────────────────

  private windowEnd(
    s: { started_at: Date },
    tz: string,
    r: CrmTrackingSetting,
  ) {
    const end = trackingWindow(
      s.started_at,
      tz,
      r.hours_start,
      r.hours_end,
    ).end;
    return end > s.started_at ? end : s.started_at;
  }

  /** Ends duty periods whose tracking hours are over. Safe to run at any time. */
  async closeExpiredSessions(now = new Date(), instituteId?: string) {
    const open = await this.prisma.crmDutySession.findMany({
      where: {
        ended_at: null,
        ...(instituteId ? { institute_id: instituteId } : {}),
      },
    });
    let closed = 0;
    const cache = new Map<string, [string, CrmTrackingSetting]>();
    for (const s of open) {
      let c = cache.get(s.institute_id);
      if (!c) {
        c = [
          (await this.core.settings(s.institute_id)).timezone,
          await this.fieldRules.rules(s.institute_id),
        ];
        cache.set(s.institute_id, c);
      }
      const end = this.windowEnd(s, c[0], c[1]);
      if (end <= now) {
        const done = await this.prisma.crmDutySession.updateMany({
          where: { session_id: s.session_id, ended_at: null },
          data: { ended_at: end, end_reason: 'hours_over' },
        });
        closed += done.count;
      }
    }
    return { closed };
  }

  async openSession(instituteId: string, userId: string) {
    await this.closeExpiredSessions(new Date(), instituteId);
    return this.prisma.crmDutySession.findFirst({
      where: { institute_id: instituteId, user_id: userId, ended_at: null },
    });
  }

  private parseWhen(raw: string | undefined, field: string): Date {
    const now = Date.now();
    const at = raw ? new Date(raw) : new Date(now);
    if (Number.isNaN(at.getTime()))
      throw new BusinessException(
        'INVALID_DATE',
        `${field} is not a date-time`,
      );
    if (at.getTime() > now + CLOCK_SKEW_MS)
      throw new BusinessException(
        'INVALID_DATE',
        `${field} is in the future. Check the phone's clock`,
      );
    if (now - at.getTime() > MAX_OFFLINE_DAYS * 86400000)
      throw new BusinessException(
        'TOO_OLD',
        `${field} is more than ${MAX_OFFLINE_DAYS} days old`,
      );
    return at;
  }

  async start(actor: CrmPlatformUser, dto: DutyStartDto) {
    const inst = actor.institute_id;
    const me = actor.eddva_user_id;
    if (dto.client_uuid) {
      const again = await this.prisma.crmDutySession.findFirst({
        where: {
          institute_id: inst,
          user_id: me,
          client_uuid: dto.client_uuid,
        },
      });
      if (again) return { ...again, replayed: true };
    }
    const at = this.parseWhen(dto.started_at, 'started_at');
    const rules = await this.fieldRules.rules(inst);
    const tz = (await this.core.settings(inst)).timezone;
    if (!withinTrackingHours(at, tz, rules.hours_start, rules.hours_end)) {
      throw new BusinessException(
        'OUTSIDE_TRACKING_HOURS',
        `Duty can only be started between ${rules.hours_start} and ${rules.hours_end}`,
        { hours_start: rules.hours_start, hours_end: rules.hours_end },
      );
    }
    const consent = await this.consentFor(inst, me, at, rules);
    const open = await this.openSession(inst, me);
    if (open) return { ...open, replayed: true };
    const end = this.windowEnd({ started_at: at }, tz, rules);
    const alreadyOver = end <= new Date();
    try {
      return await this.prisma.crmDutySession.create({
        data: {
          institute_id: inst,
          user_id: me,
          user_name: actor.user_name,
          consent_id: consent.consent_id,
          started_at: at,
          client_uuid: dto.client_uuid || null,
          ...(alreadyOver ? { ended_at: end, end_reason: 'hours_over' } : {}),
        },
      });
    } catch (err) {
      // Two requests at once: the partial unique index lets only one open period through.
      if (isUniqueViolation(err)) {
        const other = await this.openSession(inst, me);
        if (other) return { ...other, replayed: true };
      }
      throw err;
    }
  }

  /**
   * Ends duty. Also accepts a late, offline "stop" for a period the server had already closed
   * when its hours ran out, and shortens it to the time the person really stopped.
   */
  async stop(actor: CrmPlatformUser, dto: DutyStopDto) {
    const inst = actor.institute_id;
    const me = actor.eddva_user_id;
    const at = this.parseWhen(dto.ended_at, 'ended_at');
    await this.closeExpiredSessions(new Date(), inst);
    const session = await this.prisma.crmDutySession.findFirst({
      where: {
        institute_id: inst,
        user_id: me,
        started_at: { lte: at },
        OR: [
          { ended_at: null },
          { end_reason: 'hours_over', ended_at: { gt: at } },
        ],
      },
      orderBy: { started_at: 'desc' },
    });
    if (!session) return { stopped: false };
    const saved = await this.prisma.crmDutySession.update({
      where: { session_id: session.session_id },
      data: { ended_at: at, end_reason: 'user' },
    });
    return { stopped: true, session: saved };
  }

  async addPoints(actor: CrmPlatformUser, dto: LocationPointsDto) {
    const inst = actor.institute_id;
    const me = actor.eddva_user_id;
    await this.closeExpiredSessions(new Date(), inst);
    const rules = await this.fieldRules.rules(inst);
    const tz = (await this.core.settings(inst)).timezone;
    const now = Date.now();
    const oldest = now - MAX_OFFLINE_DAYS * 86400000;
    const sessions = await this.prisma.crmDutySession.findMany({
      where: {
        institute_id: inst,
        user_id: me,
        OR: [{ ended_at: null }, { ended_at: { gte: new Date(oldest) } }],
      },
      orderBy: { started_at: 'desc' },
    });
    const rows: Array<{
      institute_id: string;
      session_id: number;
      user_id: string;
      recorded_at: Date;
      latitude: number;
      longitude: number;
      accuracy_m: number;
    }> = [];
    const dropped = { off_duty: 0, outside_hours: 0, bad_time: 0 };
    for (const p of dto.points) {
      const at = new Date(p.recorded_at);
      if (at.getTime() > now + CLOCK_SKEW_MS || at.getTime() < oldest) {
        dropped.bad_time += 1;
        continue;
      }
      const s = sessions.find(
        (x) => at >= x.started_at && (!x.ended_at || at <= x.ended_at),
      );
      if (!s) {
        dropped.off_duty += 1;
        continue;
      }
      if (!withinTrackingHours(at, tz, rules.hours_start, rules.hours_end)) {
        dropped.outside_hours += 1;
        continue;
      }
      rows.push({
        institute_id: inst,
        session_id: s.session_id,
        user_id: me,
        recorded_at: at,
        latitude: p.latitude,
        longitude: p.longitude,
        accuracy_m: p.accuracy_m,
      });
    }
    // (session, time) is unique, so re-sending a batch after a dropped connection adds nothing.
    const stored = rows.length
      ? (
          await this.prisma.crmLocationPoint.createMany({
            data: rows,
            skipDuplicates: true,
          })
        ).count
      : 0;
    return {
      received: dto.points.length,
      stored,
      duplicates: rows.length - stored,
      dropped,
      on_duty: sessions.some((s) => !s.ended_at),
    };
  }

  // ── Reading location ──────────────────────────────────────────────────────

  /** Whose location the actor may look at. Their own always; others need `field_location:view`. */
  private async viewableUsers(
    actor: CrmPlatformUser,
    requested: string | undefined,
  ): Promise<string[] | undefined> {
    const userId = requested === 'me' ? actor.eddva_user_id : requested;
    if (userId === actor.eddva_user_id) return [userId];
    if (!(await this.access.hasPermission(actor, 'field_location', 'view'))) {
      if (userId) {
        await this.access.assertPermission(actor, 'field_location', 'view');
      }
      return [actor.eddva_user_id];
    }
    return this.core.narrow(await this.core.visibility(actor), userId);
  }

  async live(actor: CrmPlatformUser) {
    const inst = actor.institute_id;
    await this.closeExpiredSessions(new Date(), inst);
    const rules = await this.fieldRules.rules(inst);
    const ids = this.core.narrow(await this.core.visibility(actor));
    const sessions = await this.prisma.crmDutySession.findMany({
      where: {
        institute_id: inst,
        ended_at: null,
        ...(ids ? { user_id: { in: ids } } : {}),
      },
      orderBy: { user_name: 'asc' },
    });
    const now = Date.now();
    const people = await Promise.all(
      sessions.map(async (s) => {
        const [point, visit] = await Promise.all([
          this.prisma.crmLocationPoint.findFirst({
            where: { session_id: s.session_id },
            orderBy: { recorded_at: 'desc' },
          }),
          this.prisma.crmVisit.findFirst({
            where: { institute_id: inst, user_id: s.user_id, status: 'open' },
            include: {
              lead: { select: { lead_id: true, name: true } },
              customer: { select: { customer_id: true, name: true } },
            },
          }),
        ]);
        const age = point
          ? Math.max(0, Math.round((now - point.recorded_at.getTime()) / 1000))
          : null;
        return {
          user_id: s.user_id,
          user_name: s.user_name,
          on_duty_since: s.started_at,
          position: point
            ? {
                latitude: point.latitude,
                longitude: point.longitude,
                accuracy_m: point.accuracy_m,
                recorded_at: point.recorded_at,
              }
            : null,
          age_seconds: age,
          /** True when the position is old: show it as "last seen", never as "here now". */
          stale: age === null || age > rules.live_stale_minutes * 60,
          at_visit: visit
            ? {
                visit_id: visit.visit_id,
                name: visit.lead?.name ?? visit.customer?.name ?? 'Client',
                since: visit.check_in_at,
              }
            : null,
        };
      }),
    );
    await this.logLiveView(actor, people.length);
    return {
      server_time: new Date().toISOString(),
      live_stale_minutes: rules.live_stale_minutes,
      people,
    };
  }

  /** The live screen polls, so one audit entry per viewer per quarter hour is enough. */
  private async logLiveView(actor: CrmPlatformUser, shown: number) {
    if (shown === 0) return;
    const key = `${actor.institute_id}:${actor.eddva_user_id}`;
    const last = this.liveViewLogged.get(key) ?? 0;
    if (Date.now() - last < VIEW_LOG_EVERY_MS) return;
    this.liveViewLogged.set(key, Date.now());
    await this.audit.log(actor, {
      entityType: FIELD_ENTITY.LOCATION,
      entityId: 'live',
      action: 'view_live',
      metadata: { people_shown: shown },
    });
  }

  private routeOf(
    points: Array<{
      recorded_at: Date;
      latitude: number;
      longitude: number;
      accuracy_m: number;
    }>,
    rules: CrmTrackingSetting,
  ): Route {
    return buildRoute(
      points.map((p) => ({
        recorded_at: p.recorded_at,
        lat: p.latitude,
        lng: p.longitude,
        accuracy_m: p.accuracy_m,
      })),
      {
        maxAccuracyM: rules.max_accuracy_m,
        gapSeconds: rules.gap_minutes * 60,
      },
    );
  }

  /** One person's day: each duty period's path (gaps marked), distances and the visits made. */
  async route(actor: CrmPlatformUser, q: RouteQueryDto) {
    const inst = actor.institute_id;
    await this.closeExpiredSessions(new Date(), inst);
    const [userId] = (await this.viewableUsers(actor, q.user_id || 'me')) as [
      string,
    ];
    const rules = await this.fieldRules.rules(inst);
    const tz = (await this.core.settings(inst)).timezone;
    const date = q.date ?? localYmd(new Date(), tz);
    const day = dayRange(date, tz);
    const [sessions, visits] = await Promise.all([
      this.prisma.crmDutySession.findMany({
        where: {
          institute_id: inst,
          user_id: userId,
          started_at: { gte: day.start, lt: day.end },
        },
        include: { points: { orderBy: { recorded_at: 'asc' } } },
        orderBy: { started_at: 'asc' },
      }),
      this.prisma.crmVisit.findMany({
        where: {
          institute_id: inst,
          user_id: userId,
          status: { not: 'cancelled' },
          check_in_at: { gte: day.start, lt: day.end },
        },
        include: {
          lead: { select: { lead_id: true, name: true } },
          customer: { select: { customer_id: true, name: true } },
        },
        orderBy: { check_in_at: 'asc' },
      }),
    ]);
    const totals = {
      tracked_distance_m: 0,
      gap_distance_m: 0,
      duty_seconds: 0,
      tracked_seconds: 0,
      gap_seconds: 0,
      gaps: 0,
    };
    const now = new Date();
    const periods = sessions.map((s) => {
      const r = this.routeOf(s.points, rules);
      totals.tracked_distance_m += r.tracked_distance_m;
      totals.gap_distance_m += r.gap_distance_m;
      totals.tracked_seconds += r.tracked_seconds;
      totals.gap_seconds += r.gap_seconds;
      totals.gaps += r.gaps;
      totals.duty_seconds += Math.round(
        ((s.ended_at ?? now).getTime() - s.started_at.getTime()) / 1000,
      );
      return {
        session_id: s.session_id,
        started_at: s.started_at,
        ended_at: s.ended_at,
        end_reason: s.end_reason,
        points: r.points.map((p) => ({
          lat: p.lat,
          lng: p.lng,
          accuracy_m: p.accuracy_m,
          recorded_at: p.recorded_at,
        })),
        legs: r.legs.map((l) => ({
          kind: l.kind,
          from: { lat: l.from.lat, lng: l.from.lng, at: l.from.recorded_at },
          to: { lat: l.to.lat, lng: l.to.lng, at: l.to.recorded_at },
          distance_m: l.distance_m,
        })),
        tracked_distance_m: r.tracked_distance_m,
        gap_distance_m: r.gap_distance_m,
        gaps: r.gaps,
        ignored_inaccurate: r.ignored_inaccurate,
        ignored_jumps: r.ignored_jumps,
      };
    });
    if (userId !== actor.eddva_user_id) {
      await this.audit.log(actor, {
        entityType: FIELD_ENTITY.LOCATION,
        entityId: userId,
        action: 'view_route',
        metadata: { date },
      });
    }
    const names = await this.core.userNames(inst, [userId]);
    return {
      user_id: userId,
      user_name: names.get(userId) ?? userId,
      date,
      timezone: tz,
      totals,
      sessions: periods,
      visits: visits.map((v) => ({
        visit_id: v.visit_id,
        name: v.lead?.name ?? v.customer?.name ?? 'Client',
        status: v.status,
        check_in_at: v.check_in_at,
        check_out_at: v.check_out_at,
        latitude: v.check_in_lat,
        longitude: v.check_in_lng,
        geofence_status: v.geofence_status,
        verification: verification({
          status: v.status as 'open' | 'completed',
          geofence_status: v.geofence_status as GeofenceStatus,
          flags: v.flags,
          review_verdict: v.review_verdict as 'accepted' | 'rejected' | null,
        }),
      })),
    };
  }

  /** Per person and day: time on duty, distance travelled (measured and across gaps) and visits. */
  async summary(actor: CrmPlatformUser, q: FieldSummaryQueryDto) {
    const inst = actor.institute_id;
    await this.closeExpiredSessions(new Date(), inst);
    const rules = await this.fieldRules.rules(inst);
    const tz = (await this.core.settings(inst)).timezone;
    const to = q.to ?? localYmd(new Date(), tz);
    const from = q.from ?? addDaysYmd(to, -6);
    if (from > to || addDaysYmd(from, 31) <= to) {
      throw new BusinessException(
        'INVALID_RANGE',
        'Choose a range of 31 days or less, with "from" on or before "to"',
      );
    }
    const ids = await this.viewableUsers(actor, q.user_id || undefined);
    const range = spanRange(from, to, tz);
    const who = ids ? { user_id: { in: ids } } : {};
    const [sessions, visits] = await Promise.all([
      this.prisma.crmDutySession.findMany({
        where: {
          institute_id: inst,
          ...who,
          started_at: { gte: range.start, lt: range.end },
        },
        orderBy: { started_at: 'asc' },
      }),
      this.prisma.crmVisit.findMany({
        where: {
          institute_id: inst,
          ...who,
          status: { not: 'cancelled' },
          check_in_at: { gte: range.start, lt: range.end },
        },
        select: {
          user_id: true,
          user_name: true,
          check_in_at: true,
          status: true,
          geofence_status: true,
          flags: true,
          review_verdict: true,
        },
      }),
    ]);
    const rows = new Map<string, FieldSummaryRow>();
    const rowFor = (
      date: string,
      userId: string,
      name: string,
    ): FieldSummaryRow => {
      const key = `${date}|${userId}`;
      let r = rows.get(key);
      if (!r) {
        r = {
          date,
          user_id: userId,
          user_name: name,
          duty_seconds: 0,
          tracked_distance_m: 0,
          gap_distance_m: 0,
          gaps: 0,
          visits: 0,
          confirmed: 0,
          needs_review: 0,
          rejected: 0,
        };
        rows.set(key, r);
      }
      return r;
    };
    const now = new Date();
    // One period's points at a time keeps memory flat however long the range is.
    for (const s of sessions) {
      const points = await this.prisma.crmLocationPoint.findMany({
        where: { session_id: s.session_id },
        orderBy: { recorded_at: 'asc' },
        select: {
          recorded_at: true,
          latitude: true,
          longitude: true,
          accuracy_m: true,
        },
      });
      const r = this.routeOf(points, rules);
      const row = rowFor(localYmd(s.started_at, tz), s.user_id, s.user_name);
      row.duty_seconds += Math.round(
        ((s.ended_at ?? now).getTime() - s.started_at.getTime()) / 1000,
      );
      row.tracked_distance_m += r.tracked_distance_m;
      row.gap_distance_m += r.gap_distance_m;
      row.gaps += r.gaps;
    }
    for (const v of visits) {
      const row = rowFor(localYmd(v.check_in_at, tz), v.user_id, v.user_name);
      row.visits += 1;
      const state = verification({
        status: v.status as 'open' | 'completed',
        geofence_status: v.geofence_status as GeofenceStatus,
        flags: v.flags,
        review_verdict: v.review_verdict as 'accepted' | 'rejected' | null,
      });
      if (state === 'confirmed' || state === 'accepted') row.confirmed += 1;
      if (state === 'needs_review') row.needs_review += 1;
      if (state === 'rejected') row.rejected += 1;
    }
    const others = [...rows.values()].filter(
      (r) => r.user_id !== actor.eddva_user_id,
    );
    if (others.length) {
      await this.audit.log(actor, {
        entityType: FIELD_ENTITY.LOCATION,
        entityId: q.user_id || 'team',
        action: 'view_summary',
        metadata: { from, to },
      });
    }
    return {
      from,
      to,
      rows: [...rows.values()].sort(
        (a, b) =>
          b.date.localeCompare(a.date) ||
          a.user_name.localeCompare(b.user_name),
      ),
    };
  }

  /** Everything the mobile app needs to draw its duty card. */
  async mine(actor: CrmPlatformUser) {
    const inst = actor.institute_id;
    const me = actor.eddva_user_id;
    const session: CrmDutySession | null = await this.openSession(inst, me);
    const [rules, consent, settings] = await Promise.all([
      this.fieldRules.rules(inst),
      this.activeConsent(inst, me),
      this.core.settings(inst),
    ]);
    const [canShare, canVisit, canSetSite] = await Promise.all([
      this.access.hasPermission(actor, 'field_location', 'share'),
      this.access.hasPermission(actor, 'field_visits', 'create'),
      this.access.hasPermission(actor, 'field_visits', 'set_site'),
    ]);
    const presented = this.fieldRules.present(rules);
    const { telephony: _telephony, ...publicRules } = presented;
    void _telephony;
    return {
      server_time: new Date().toISOString(),
      timezone: settings.timezone,
      rules: publicRules,
      consent_current: consent?.version === rules.consent_version,
      consent_accepted_at: consent?.accepted_at ?? null,
      duty: session,
      can: { share: canShare, visit: canVisit, set_site: canSetSite },
    };
  }
}
