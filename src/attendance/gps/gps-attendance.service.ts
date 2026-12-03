import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceEngineService } from '../common/attendance-engine.service';
import { AttendanceScopeService, AttReach } from '../common/attendance-scope.service';
import { BusinessException } from '../common/business-exception';

export interface Position {
  latitude: number;
  longitude: number;
  accuracy: number;
}

/** Who is checking in, already worked out by the caller. */
export interface GpsPerson {
  instituteId: string;
  userRef: string;
  name: string;
  type: 'student' | 'employee';
  studentId: number | null;
  employeeId: number | null;
  /** The attendance branches this person belongs to. */
  branchIds: number[];
}

const MIN_ACCURACY_ALLOWED = 100;

export function distanceMetres(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(bLat - aLat) / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))));
}
/** Near enough, and sure enough? Otherwise the record is kept and a person reviews it: nobody is turned away. */
export function isInside(distance: number, accuracy: number, radius: number): boolean {
  return distance <= radius && accuracy <= Math.max(radius, MIN_ACCURACY_ALLOWED);
}
export const indiaDay = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(at);
const dateOnly = (day: string) => new Date(`${day}T00:00:00.000Z`);
const bare = (userRef: string) => userRef.slice(userRef.indexOf(':') + 1);

/**
 * ERP_GPS_ATTENDANCE. Check-in and check-out against a location per attendance branch. Students come through the LMS, employees
 * from the ERP. The GPS record is the evidence; when the person is in this module's roster, an accepted (or later approved) record
 * is also written into the day's attendance (source `gps`).
 */
@Injectable()
export class GpsAttendanceService {
  private readonly logger = new Logger(GpsAttendanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: AttendanceEngineService,
    private readonly scope: AttendanceScopeService,
  ) {}

  // ───────────────────────────── who is this ─────────────────────────────
  /**
   * A student coming from the LMS. Branches: those of the platform branches the LMS names, plus the branch of their attendance roster
   * entry when there is one (`student_ref` = their LMS id).
   */
  async lmsStudent(input: { platformTenantId: string; userRef: string; name: string; platformBranchIds: string[] }): Promise<GpsPerson> {
    const tenant = await this.prisma.erpTenant.findFirst({ where: { platform_tenant_id: input.platformTenantId }, select: { id: true, institute_id: true } });
    if (!tenant) throw new NotFoundException('This institute is not set up in the ERP.');
    const instituteId = tenant.institute_id;
    const roster = await this.prisma.attendanceStudent.findFirst({
      where: { institute_id: instituteId, status: 'active', student_ref: { in: [input.userRef, bare(input.userRef)] } },
      include: { section: { select: { class: { select: { branch_id: true } } } } },
    });
    const named = input.platformBranchIds.length
      ? await this.prisma.erpBranch.findMany({ where: { tenant_id: tenant.id, platform_branch_id: { in: input.platformBranchIds } }, select: { id: true } })
      : [];
    const mirrored = named.length
      ? await this.prisma.attendanceBranch.findMany({ where: { institute_id: instituteId, erp_branch_id: { in: named.map((b) => b.id) }, is_active: true }, select: { branch_id: true } })
      : [];
    const branchIds = new Set(mirrored.map((b) => b.branch_id));
    if (roster) branchIds.add(roster.section.class.branch_id);
    return { instituteId, userRef: input.userRef, name: input.name, type: 'student', studentId: roster?.student_id ?? null, employeeId: null, branchIds: [...branchIds] };
  }

  /**
   * The signed-in employee. Matched by the employee's "staff id in the Staff module": either the sign-in itself, or the Staff record
   * that belongs to this sign-in (its number or code).
   */
  async employee(actor: AttActor): Promise<GpsPerson> {
    const ids = [actor.eddva_user_id, bare(actor.eddva_user_id)];
    const staff = await this.prisma.staffMember.findMany({
      where: { institute_id: actor.institute_id, lms_user_id: { in: ids } },
      select: { staff_id: true, staff_code: true },
    });
    const refs = [...ids, ...staff.flatMap((s) => [String(s.staff_id), s.staff_code])];
    const employee = await this.prisma.attendanceEmployee.findFirst({
      where: { institute_id: actor.institute_id, status: 'active', staff_ref: { in: refs } },
    });
    if (!employee) {
      throw new BusinessException('NOT_AN_EMPLOYEE', 'Your sign-in is not matched to an employee in Attendance. Ask your admin to link it.');
    }
    return {
      instituteId: actor.institute_id, userRef: actor.eddva_user_id, name: employee.name, type: 'employee', studentId: null,
      employeeId: employee.employee_id, branchIds: [employee.branch_id],
    };
  }

  // ───────────────────────────── check in and out ─────────────────────────────
  async me(person: GpsPerson, now = new Date()) {
    const [sites, today] = await Promise.all([this.sitesOf(person), this.recordOf(person, indiaDay(now))]);
    return { sites: sites.map((s) => ({ branchId: s.branch_id, branchName: s.name, radiusM: s.radius_m })), today: today && view(today) };
  }

  history(person: GpsPerson) {
    return this.prisma.attendanceGpsCheckin
      .findMany({ where: { institute_id: person.instituteId, user_ref: person.userRef }, orderBy: { day: 'desc' }, take: 31 })
      .then((rows) => rows.map(view));
  }

  /** Safe to press twice: the first check-in of the day stands. */
  async checkIn(person: GpsPerson, at: Position, now = new Date()) {
    const day = indiaDay(now);
    const existing = await this.recordOf(person, day);
    if (existing) return { alreadyCheckedIn: true, record: view(existing) };
    const sites = await this.sitesOf(person);
    if (!sites.length) throw new BadRequestException('GPS attendance is not set up for your branch.');
    const nearest = sites
      .map((s) => ({ s, distance: distanceMetres(at.latitude, at.longitude, s.latitude, s.longitude) }))
      .sort((a, b) => a.distance - b.distance)[0];
    const status = isInside(nearest.distance, at.accuracy, nearest.s.radius_m) ? 'accepted' : 'review';
    let row;
    try {
      row = await this.prisma.attendanceGpsCheckin.create({
        data: {
          institute_id: person.instituteId, user_ref: person.userRef, person_name: person.name, person_type: person.type,
          student_id: person.studentId, employee_id: person.employeeId, branch_id: nearest.s.branch_id, day: dateOnly(day), status,
          check_in_at: now, in_latitude: at.latitude, in_longitude: at.longitude, in_accuracy_m: Math.round(at.accuracy), in_distance_m: nearest.distance,
        },
      });
    } catch (e) {
      const raced = await this.recordOf(person, day);
      if (raced) return { alreadyCheckedIn: true, record: view(raced) };
      throw e;
    }
    if (status === 'accepted') await this.writeAttendance(row.checkin_id);
    return { alreadyCheckedIn: false, record: view((await this.recordOf(person, day))!) };
  }

  async checkOut(person: GpsPerson, at: Position, now = new Date()) {
    const day = indiaDay(now);
    const record = await this.recordOf(person, day);
    if (!record) throw new BusinessException('NOT_CHECKED_IN', 'Check in first.');
    if (record.check_out_at) return { alreadyCheckedOut: true, record: view(record) };
    const site = await this.prisma.attendanceGpsSite.findFirst({ where: { branch_id: record.branch_id, institute_id: person.instituteId } });
    const distance = site ? distanceMetres(at.latitude, at.longitude, site.latitude, site.longitude) : 0;
    const outside = !site || !isInside(distance, at.accuracy, site.radius_m);
    // a check-out from elsewhere sends an accepted record to review; it never overrides a person's decision
    const status = outside && record.status === 'accepted' ? 'review' : record.status;
    await this.prisma.attendanceGpsCheckin.updateMany({
      where: { checkin_id: record.checkin_id, institute_id: person.instituteId, check_out_at: null },
      data: { check_out_at: now, out_latitude: at.latitude, out_longitude: at.longitude, out_accuracy_m: Math.round(at.accuracy), out_distance_m: distance, status },
    });
    if (status === 'accepted' || status === 'approved') await this.writeAttendance(record.checkin_id);
    return { alreadyCheckedOut: false, record: view((await this.recordOf(person, day))!) };
  }

  /** Writes into the day's attendance what has not been written yet. Never fails the check-in: the GPS record is kept either way. */
  private async writeAttendance(checkinId: number): Promise<void> {
    const r = await this.prisma.attendanceGpsCheckin.findUnique({ where: { checkin_id: checkinId } });
    if (!r) return;
    try {
      const punch = async (at: Date) => {
        if (r.student_id) {
          const student = await this.prisma.attendanceStudent.findFirst({ where: { student_id: r.student_id, institute_id: r.institute_id }, select: { student_id: true, section_id: true } });
          if (student) await this.engine.studentPunch(r.institute_id, student, at, 'gps');
          return !!student;
        }
        if (r.employee_id) {
          await this.engine.staffPunch(r.institute_id, { employee_id: r.employee_id }, at, 'gps');
          return true;
        }
        return false;
      };
      if (!r.in_recorded && (await punch(r.check_in_at))) {
        await this.prisma.attendanceGpsCheckin.update({ where: { checkin_id: checkinId }, data: { in_recorded: true } });
      }
      if (r.check_out_at && !r.out_recorded && (await punch(r.check_out_at))) {
        await this.prisma.attendanceGpsCheckin.update({ where: { checkin_id: checkinId }, data: { out_recorded: true } });
      }
    } catch (e) {
      this.logger.error(`GPS record #${checkinId} was saved but not written to attendance: ${(e as Error).message}`);
    }
  }

  private recordOf(person: GpsPerson, day: string) {
    return this.prisma.attendanceGpsCheckin.findFirst({ where: { institute_id: person.instituteId, user_ref: person.userRef, day: dateOnly(day) } });
  }

  private async sitesOf(person: GpsPerson) {
    if (!person.branchIds.length) return [];
    const [sites, branches] = await Promise.all([
      this.prisma.attendanceGpsSite.findMany({ where: { institute_id: person.instituteId, branch_id: { in: person.branchIds }, is_active: true } }),
      this.prisma.attendanceBranch.findMany({ where: { institute_id: person.instituteId, branch_id: { in: person.branchIds }, is_active: true }, select: { branch_id: true, name: true } }),
    ]);
    const name = new Map(branches.map((b) => [b.branch_id, b.name]));
    return sites.filter((s) => name.has(s.branch_id)).map((s) => ({ ...s, name: name.get(s.branch_id)! }));
  }

  // ───────────────────────────── locations, records, review ─────────────────────────────
  private branchWhere(actor: AttActor, r: AttReach): Prisma.AttendanceBranchWhereInput {
    return { institute_id: actor.institute_id, ...(r.unrestricted ? {} : { branch_id: { in: r.ids } }) };
  }

  async sites(actor: AttActor) {
    const r = await this.scope.reachOf(actor);
    const branches = await this.prisma.attendanceBranch.findMany({ where: { ...this.branchWhere(actor, r), is_active: true }, orderBy: { name: 'asc' } });
    const sites = await this.prisma.attendanceGpsSite.findMany({ where: { institute_id: actor.institute_id, branch_id: { in: branches.map((b) => b.branch_id) } } });
    const byId = new Map(sites.map((s) => [s.branch_id, s]));
    return branches.map((b) => {
      const s = byId.get(b.branch_id);
      return { branchId: b.branch_id, branchName: b.name, code: b.code, latitude: s?.latitude ?? null, longitude: s?.longitude ?? null, radiusM: s?.radius_m ?? null, isActive: s?.is_active ?? null };
    });
  }

  async setSite(actor: AttActor, branchId: number, site: { latitude: number; longitude: number; radiusM: number; isActive?: boolean }) {
    const r = await this.scope.reachOf(actor);
    const branch = await this.prisma.attendanceBranch.findFirst({ where: { AND: [this.branchWhere(actor, r), { branch_id: branchId }] }, select: { branch_id: true } });
    if (!branch) throw new NotFoundException(`Branch #${branchId} not found`);
    await this.scope.assertWritable(actor, branchId);
    const data = { institute_id: actor.institute_id, latitude: site.latitude, longitude: site.longitude, radius_m: site.radiusM, is_active: site.isActive ?? true, updated_at: new Date() };
    await this.prisma.attendanceGpsSite.upsert({ where: { branch_id: branchId }, create: { branch_id: branchId, ...data }, update: data });
    return (await this.sites(actor)).find((s) => s.branchId === branchId);
  }

  async records(actor: AttActor, q: { day?: string; status?: string; personType?: 'student' | 'employee' }, now = new Date()) {
    const r = await this.scope.reachOf(actor);
    const rows = await this.prisma.attendanceGpsCheckin.findMany({
      where: {
        institute_id: actor.institute_id, day: dateOnly(q.day ?? indiaDay(now)),
        ...(r.unrestricted ? {} : { branch_id: { in: r.ids } }),
        ...(q.status ? { status: q.status } : {}),
        ...(q.personType ? { person_type: q.personType } : {}),
      },
      orderBy: { check_in_at: 'asc' },
      take: 1000,
    });
    const branches = await this.prisma.attendanceBranch.findMany({ where: { institute_id: actor.institute_id }, select: { branch_id: true, name: true } });
    const name = new Map(branches.map((b) => [b.branch_id, b.name]));
    return rows.map((row) => ({
      ...view(row), fullName: row.person_name, personType: row.person_type, branchName: name.get(row.branch_id) ?? null,
      inRoster: !!(row.student_id || row.employee_id), userRef: row.user_ref,
    }));
  }

  async decide(actor: AttActor, checkinId: number, decision: 'approved' | 'rejected', note?: string) {
    const r = await this.scope.reachOf(actor);
    const row = await this.prisma.attendanceGpsCheckin.findFirst({
      where: { checkin_id: checkinId, institute_id: actor.institute_id, ...(r.unrestricted ? {} : { branch_id: { in: r.ids } }) },
    });
    if (!row) throw new NotFoundException('Record not found');
    if (row.user_ref === actor.eddva_user_id) throw new ForbiddenException('You cannot review your own attendance.');
    await this.scope.assertWritable(actor, row.branch_id);
    const done = await this.prisma.attendanceGpsCheckin.updateMany({
      where: { checkin_id: checkinId, institute_id: actor.institute_id, status: 'review' },
      data: { status: decision, decided_by: actor.eddva_user_id, decided_at: new Date(), decision_note: note ?? null },
    });
    if (!done.count) throw new BusinessException('NOT_IN_REVIEW', 'This record is not waiting for review.');
    if (decision === 'approved') await this.writeAttendance(checkinId);
    return { id: checkinId, status: decision };
  }
}

type Row = Prisma.AttendanceGpsCheckinGetPayload<object>;
function view(r: Row) {
  return {
    id: r.checkin_id, branchId: r.branch_id, day: r.day.toISOString().slice(0, 10), status: r.status,
    checkInAt: r.check_in_at, inDistanceM: r.in_distance_m, inAccuracyM: r.in_accuracy_m,
    checkOutAt: r.check_out_at, outDistanceM: r.out_distance_m, decisionNote: r.decision_note,
  };
}
