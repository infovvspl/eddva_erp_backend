import {
  buildRoute,
  geofence,
  haversineMetres,
  impossibleTravel,
  trackingWindow,
  verification,
  withFlag,
  withinTrackingHours,
  type TrackPoint,
} from './field-geo';

const BASE = { lat: 20.2961, lng: 85.8245 };
/** A point `metres` north of BASE (1 degree of latitude ≈ 111 195 m). */
const north = (metres: number) => ({
  lat: BASE.lat + metres / 111_195,
  lng: BASE.lng,
});
const T0 = Date.parse('2026-11-26T05:00:00Z');
const point = (
  seconds: number,
  metres: number,
  accuracy_m = 10,
): TrackPoint => ({
  ...north(metres),
  accuracy_m,
  recorded_at: new Date(T0 + seconds * 1000),
});
const OPTIONS = { maxAccuracyM: 100, gapSeconds: 300 };

describe('haversineMetres', () => {
  it('measures known distances', () => {
    expect(haversineMetres(BASE, BASE)).toBe(0);
    expect(haversineMetres(BASE, north(1000))).toBeCloseTo(1000, 0);
    // One degree of longitude on the equator.
    expect(haversineMetres({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(
      111_195,
      -1,
    );
  });
});

describe('geofence', () => {
  const site = { ...BASE, radius_m: 200 };
  const at = (metres: number, accuracy_m: number) =>
    geofence({ ...north(metres), accuracy_m }, site, 100).status;

  it('confirms only an accurate fix within the radius', () => {
    expect(at(50, 10)).toBe('inside');
    expect(at(199, 100)).toBe('inside');
  });
  it('never confirms a vague fix, however close', () => {
    expect(at(0, 101)).toBe('uncertain');
    expect(at(0, 5000)).toBe('uncertain');
  });
  it('says outside only when even the error cannot bring it in', () => {
    expect(at(250, 40)).toBe('outside');
    expect(at(250, 60)).toBe('uncertain');
    expect(at(5000, 100)).toBe('outside');
  });
  it('reports a missing site and rounds the distance', () => {
    expect(geofence({ ...BASE, accuracy_m: 5 }, null, 100)).toEqual({
      status: 'no_site',
      distance_m: null,
    });
    expect(
      geofence({ ...north(123.4), accuracy_m: 5 }, site, 100).distance_m,
    ).toBe(123);
  });
});

describe('buildRoute', () => {
  it('adds up steady movement, whatever order the points arrive in', () => {
    const route = buildRoute(
      [point(120, 200), point(0, 0), point(60, 100), point(180, 300)],
      OPTIONS,
    );
    expect(route.tracked_distance_m).toBeCloseTo(300, -1);
    expect(route.gap_distance_m).toBe(0);
    expect(route.tracked_seconds).toBe(180);
    expect(route.legs).toHaveLength(3);
  });

  it('adds no distance for GPS jitter while standing still', () => {
    const wobble = [0, 8, -6, 9, -9, 4].map((m, i) => point(i * 60, m, 20));
    const route = buildRoute(wobble, OPTIONS);
    expect(route.tracked_distance_m).toBe(0);
    expect(route.gaps).toBe(0);
  });

  it('still counts a slow walk made of small steps', () => {
    const walk = Array.from({ length: 21 }, (_, i) => point(i * 10, i * 10));
    expect(buildRoute(walk, OPTIONS).tracked_distance_m).toBeCloseTo(200, -1);
  });

  it('keeps silence apart as a gap instead of pretending it was measured', () => {
    const route = buildRoute(
      [point(0, 0), point(60, 100), point(60 + 1800, 5100), point(1920, 5200)],
      OPTIONS,
    );
    expect(route.gaps).toBe(1);
    expect(route.gap_distance_m).toBeCloseTo(5000, -2);
    expect(route.gap_seconds).toBe(1800);
    expect(route.tracked_distance_m).toBeCloseTo(200, -1);
    expect(route.legs.map((l) => l.kind)).toEqual([
      'tracked',
      'gap',
      'tracked',
    ]);
  });

  it('does not call it a gap when the phone keeps reporting from one place', () => {
    const still = Array.from({ length: 12 }, (_, i) => point(i * 60, 0));
    const route = buildRoute(still, OPTIONS);
    expect(route.gaps).toBe(0);
    expect(route.tracked_seconds).toBe(660);
  });

  it('ignores vague fixes and impossible jumps', () => {
    const route = buildRoute(
      [
        point(0, 0),
        point(30, 3000, 500), // vague
        point(60, 100),
        point(70, 40_000), // a jump: 40 km in 10 s
        point(120, 200),
      ],
      OPTIONS,
    );
    expect(route.ignored_inaccurate).toBe(1);
    expect(route.ignored_jumps).toBe(1);
    expect(route.tracked_distance_m).toBeCloseTo(200, -1);
    expect(route.points).toHaveLength(3);
  });

  it('copes with nothing and with one point', () => {
    expect(buildRoute([], OPTIONS).tracked_distance_m).toBe(0);
    expect(buildRoute([point(0, 0)], OPTIONS).points).toHaveLength(1);
  });
});

describe('tracking hours', () => {
  const TZ = 'Asia/Kolkata';
  const local = (hhmm: string) => new Date(`2026-11-26T${hhmm}:00+05:30`);

  it('follows the institute time zone, edges included', () => {
    const inside = (t: string) =>
      withinTrackingHours(local(t), TZ, '07:00', '21:00');
    expect(inside('06:59')).toBe(false);
    expect(inside('07:00')).toBe(true);
    expect(inside('21:00')).toBe(true);
    expect(inside('21:01')).toBe(false);
  });

  it("uses the local day, not the server's", () => {
    // 00:30 in India is still the previous day in UTC.
    const w = trackingWindow(local('00:30'), TZ, '07:00', '21:00');
    expect(w.start.toISOString()).toBe('2026-11-26T01:30:00.000Z');
    expect(w.end.toISOString()).toBe('2026-11-26T15:30:00.000Z');
  });
});

describe('impossibleTravel', () => {
  const stamp = (metres: number, minutes: number, accuracy_m = 10) => ({
    ...north(metres),
    accuracy_m,
    at: new Date(T0 + minutes * 60000),
  });
  it('flags 100 km in ten minutes', () => {
    expect(impossibleTravel(stamp(0, 0), stamp(100_000, 10))).toBe(true);
  });
  it('allows ordinary driving and short hops', () => {
    expect(impossibleTravel(stamp(0, 0), stamp(10_000, 15))).toBe(false);
    expect(impossibleTravel(stamp(0, 0), stamp(1500, 0))).toBe(false);
  });
  it('allows for both fixes being vague', () => {
    expect(impossibleTravel(stamp(0, 0, 3000), stamp(6000, 1, 3000))).toBe(
      false,
    );
  });
});

describe('verification and flags', () => {
  const v = (over: Partial<Parameters<typeof verification>[0]>) =>
    verification({
      status: 'completed',
      geofence_status: 'inside',
      flags: [],
      review_verdict: null,
      ...over,
    });

  it('confirms only a clean visit inside the geofence', () => {
    expect(v({})).toBe('confirmed');
    expect(v({ geofence_status: 'no_site' })).toBe('needs_review');
    expect(v({ geofence_status: 'uncertain' })).toBe('needs_review');
    expect(v({ flags: ['photo_reused'] })).toBe('needs_review');
    expect(v({ status: 'open' })).toBe('in_progress');
  });
  it("lets a manager's review win", () => {
    expect(v({ flags: ['synced_late'], review_verdict: 'accepted' })).toBe(
      'accepted',
    );
    expect(v({ review_verdict: 'rejected' })).toBe('rejected');
  });
  it('keeps flags unique and removable', () => {
    const f = withFlag(
      withFlag(['synced_late'], 'photo_missing'),
      'synced_late',
    );
    expect(f).toEqual(['photo_missing', 'synced_late']);
    expect(withFlag(f, 'photo_missing', false)).toEqual(['synced_late']);
  });
});
