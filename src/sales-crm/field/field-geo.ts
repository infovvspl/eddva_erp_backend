/**
 * Pure rules of field tracking — distance, geofence, route building, tracking hours and the
 * doubts raised about a visit. No database, no Nest, so every rule is unit tested directly.
 *
 * A phone's position is evidence, not proof: it can be inaccurate indoors and it can be faked.
 * These rules therefore never claim more than the data supports — an unsure position is
 * "uncertain", a hole in a route is a "gap", and anything odd is a flag for a manager to review.
 */
import { localDayStart, localYmd } from '../common/crm-time.util';

export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_M = 6_371_008.8;
const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversineMetres(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type GeofenceStatus = 'inside' | 'outside' | 'uncertain' | 'no_site';

/**
 * Where a check-in is relative to the client's saved site.
 *  - `inside`: within the radius, by a fix accurate enough to trust;
 *  - `outside`: beyond the radius even after allowing for the fix's whole error;
 *  - `uncertain`: everything in between — including any fix too vague to confirm presence.
 */
export function geofence(
  fix: LatLng & { accuracy_m: number },
  site: (LatLng & { radius_m: number }) | null,
  maxAccuracyM: number,
): { status: GeofenceStatus; distance_m: number | null } {
  if (!site) return { status: 'no_site', distance_m: null };
  const distance = haversineMetres(fix, site);
  const rounded = Math.round(distance);
  if (distance <= site.radius_m && fix.accuracy_m <= maxAccuracyM)
    return { status: 'inside', distance_m: rounded };
  if (distance - fix.accuracy_m > site.radius_m)
    return { status: 'outside', distance_m: rounded };
  return { status: 'uncertain', distance_m: rounded };
}

// ── Routes ──────────────────────────────────────────────────────────────────

export interface TrackPoint extends LatLng {
  recorded_at: Date;
  accuracy_m: number;
}

export interface RouteLeg {
  /** `tracked`: points arrived steadily. `gap`: the phone sent nothing for a while. */
  kind: 'tracked' | 'gap';
  from: TrackPoint;
  to: TrackPoint;
  distance_m: number;
}

export interface Route {
  legs: RouteLeg[];
  /** Points that survived the accuracy and jump filters, in time order. */
  points: TrackPoint[];
  /** Distance measured while points were arriving steadily. */
  tracked_distance_m: number;
  /** Straight-line distance across gaps. The real path was probably longer, or unknown. */
  gap_distance_m: number;
  tracked_seconds: number;
  gap_seconds: number;
  gaps: number;
  ignored_inaccurate: number;
  ignored_jumps: number;
}

export interface RouteOptions {
  maxAccuracyM: number;
  /** Silence longer than this between two points makes the leg a gap. */
  gapSeconds: number;
  /** Faster than this between two fixes is a GPS jump, not travel. */
  maxSpeedKmh?: number;
  /** Movement smaller than this is treated as GPS jitter while standing still. */
  minMoveM?: number;
}

const speedKmh = (metres: number, seconds: number) =>
  seconds <= 0 ? Number.POSITIVE_INFINITY : (metres / seconds) * 3.6;

/**
 * Turns the raw points of ONE duty session into legs. Inaccurate fixes and impossible jumps are
 * ignored, and small wobbles around a standing position add no distance.
 */
export function buildRoute(raw: TrackPoint[], options: RouteOptions): Route {
  const maxSpeed = options.maxSpeedKmh ?? 200;
  const minMove = options.minMoveM ?? 15;
  const sorted = [...raw].sort(
    (a, b) => a.recorded_at.getTime() - b.recorded_at.getTime(),
  );
  const route: Route = {
    legs: [],
    points: [],
    tracked_distance_m: 0,
    gap_distance_m: 0,
    tracked_seconds: 0,
    gap_seconds: 0,
    gaps: 0,
    ignored_inaccurate: 0,
    ignored_jumps: 0,
  };
  /** Where distance is measured from: only moves when the person has really moved. */
  let anchor: TrackPoint | null = null;
  /** The latest good fix: decides whether the phone went silent. */
  let previous: TrackPoint | null = null;

  for (const p of sorted) {
    if (p.accuracy_m > options.maxAccuracyM) {
      route.ignored_inaccurate += 1;
      continue;
    }
    if (!anchor || !previous) {
      anchor = previous = p;
      route.points.push(p);
      continue;
    }
    const sinceLast =
      (p.recorded_at.getTime() - previous.recorded_at.getTime()) / 1000;
    if (sinceLast <= 0) continue;
    const fromPrevious = haversineMetres(previous, p);
    if (fromPrevious > 500 && speedKmh(fromPrevious, sinceLast) > maxSpeed) {
      route.ignored_jumps += 1;
      continue;
    }
    const moved = haversineMetres(anchor, p);
    const isGap = sinceLast > options.gapSeconds;
    if (isGap) {
      route.legs.push({
        kind: 'gap',
        from: previous,
        to: p,
        distance_m: Math.round(fromPrevious),
      });
      route.gaps += 1;
      route.gap_seconds += sinceLast;
      route.gap_distance_m += fromPrevious;
      anchor = p;
    } else {
      route.tracked_seconds += sinceLast;
      const threshold = Math.max(minMove, Math.min(p.accuracy_m, 50));
      if (moved >= threshold) {
        route.legs.push({
          kind: 'tracked',
          from: anchor,
          to: p,
          distance_m: Math.round(moved),
        });
        route.tracked_distance_m += moved;
        anchor = p;
      }
    }
    previous = p;
    route.points.push(p);
  }
  route.tracked_distance_m = Math.round(route.tracked_distance_m);
  route.gap_distance_m = Math.round(route.gap_distance_m);
  route.tracked_seconds = Math.round(route.tracked_seconds);
  route.gap_seconds = Math.round(route.gap_seconds);
  return route;
}

// ── Tracking hours ──────────────────────────────────────────────────────────

export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const minutesOf = (hhmm: string): number =>
  Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** The window during which location may be recorded on the local day containing `instant`. */
export function trackingWindow(
  instant: Date,
  tz: string,
  startHhmm: string,
  endHhmm: string,
): { start: Date; end: Date } {
  const midnight = localDayStart(localYmd(instant, tz), tz).getTime();
  return {
    start: new Date(midnight + minutesOf(startHhmm) * 60000),
    end: new Date(midnight + minutesOf(endHhmm) * 60000),
  };
}

export function withinTrackingHours(
  instant: Date,
  tz: string,
  startHhmm: string,
  endHhmm: string,
): boolean {
  const w = trackingWindow(instant, tz, startHhmm, endHhmm);
  return instant >= w.start && instant <= w.end;
}

// ── Doubts about a visit ────────────────────────────────────────────────────

export const VISIT_FLAGS = {
  low_accuracy: 'The location fix was too vague to confirm presence',
  synced_late: 'Uploaded well after it was recorded (offline, or held back)',
  impossible_travel:
    'Too far from the previous recorded position for the time between them',
  checkout_outside: 'Checked out away from the client site',
  short_visit: 'Checked out less than two minutes after checking in',
  photo_reused: 'The same photo file is attached to another visit',
  photo_old: 'The photo file is older than the visit',
  photo_missing: 'A photo is required and none was attached',
} as const;
export type VisitFlag = keyof typeof VISIT_FLAGS;

/** An upload this long after the event is worth knowing about. */
export const LATE_SYNC_MINUTES = 15;

/** Were two timed positions too far apart to travel between? */
export function impossibleTravel(
  a: LatLng & { at: Date; accuracy_m: number },
  b: LatLng & { at: Date; accuracy_m: number },
  maxSpeedKmh = 200,
): boolean {
  const metres = haversineMetres(a, b) - a.accuracy_m - b.accuracy_m;
  if (metres <= 2000) return false;
  const seconds = Math.abs(b.at.getTime() - a.at.getTime()) / 1000;
  return speedKmh(metres, seconds) > maxSpeedKmh;
}

export type VisitVerification =
  'confirmed' | 'needs_review' | 'accepted' | 'rejected' | 'in_progress';

/**
 * The one-word answer a manager reads. A manager's review always wins; otherwise a finished visit
 * is `confirmed` only when the check-in was inside the geofence and nothing raised a doubt.
 */
export function verification(v: {
  status: 'open' | 'completed' | 'cancelled';
  geofence_status: GeofenceStatus;
  flags: string[];
  review_verdict: 'accepted' | 'rejected' | null;
}): VisitVerification {
  if (v.review_verdict) return v.review_verdict;
  if (v.status === 'open') return 'in_progress';
  return v.geofence_status === 'inside' && v.flags.length === 0
    ? 'confirmed'
    : 'needs_review';
}

/** Adds or removes one flag, keeping the list unique and ordered. */
export function withFlag(
  flags: string[],
  flag: VisitFlag,
  present = true,
): string[] {
  const set = new Set(flags);
  if (present) set.add(flag);
  else set.delete(flag);
  return [...set].sort();
}
