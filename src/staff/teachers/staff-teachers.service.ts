import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StaffPlatformUser } from '../auth/staff-auth.service';
import { StaffAuditService } from '../common/staff-audit.service';
import { STAFF_ENTITY } from '../common/staff-entities';
import { StaffNumberingService } from '../common/staff-numbering.service';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { LeaveBalancesService } from '../leave-balances/leave-balances.service';
import { StaffLmsSyncService } from '../lms-sync/staff-lms-sync.service';
import { AddTeacherDto, QueryTeachersDto, UpdateTeacherDto } from './staff-teachers.dto';

/** The form fields kept in the staff member's `profile` (everything the staff record has no column for). */
const PROFILE_TEXT = [
  'nationalId', 'dob', 'gender', 'bloodGroup', 'maritalStatus', 'nationality', 'religion', 'qualification', 'degree', 'specialization', 'institute', 'passingYear',
  'languages', 'achievements', 'experience', 'salary', 'currentAddress', 'permanentAddress', 'city', 'state', 'country', 'pinCode',
  'allergies', 'medicalConditions', 'emergencyContact', 'guardianContact', 'emergencyDoctor', 'disability', 'profileImage', 'shift', 'officeHoursStart', 'officeHoursEnd', 'maxHoursPerWeek', 'employmentType',
] as const;
const MAX_DOC_CHARS = 3_000_000; // ~2 MB of file as base64
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class StaffTeachersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: StaffAuditService,
    private readonly numbering: StaffNumberingService,
    private readonly leaveBalances: LeaveBalancesService,
    private readonly lmsSync: StaffLmsSyncService,
  ) {}

  /** Keeps only the known form fields, as short text, and checks the ones with a fixed format (the same rules as the LMS form). */
  private cleanProfile(raw: Record<string, unknown> | undefined): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const src = raw ?? {};
    for (const k of PROFILE_TEXT) { const v = src[k]; if (typeof v === 'string' && v.trim() !== '') out[k] = v.trim().slice(0, 500); }
    if (Array.isArray(src.weekdays)) out.weekdays = src.weekdays.filter((d) => typeof d === 'string').slice(0, 7);
    for (const k of ['educationDetails', 'experienceDetails'] as const) {
      if (Array.isArray(src[k])) out[k] = (src[k] as Record<string, unknown>[]).slice(0, 30).map((r) => Object.fromEntries(Object.entries(r ?? {}).filter(([, v]) => typeof v === 'string').map(([a, v]) => [a.slice(0, 40), String(v).slice(0, 300)])));
    }
    if (src.documents && typeof src.documents === 'object') {
      const docs: Record<string, string> = {};
      for (const [name, data] of Object.entries(src.documents as Record<string, unknown>)) if (typeof data === 'string' && data.length <= MAX_DOC_CHARS) docs[name.slice(0, 80)] = data;
      if (Object.keys(docs).length) out.documents = docs;
    }
    const bad = (m: string) => { throw new BadRequestException(m); };
    if (out.nationalId && !/^\d{12}$/.test(String(out.nationalId))) bad('Aadhaar must be exactly 12 digits');
    if (out.pinCode && !/^\d{6}$/.test(String(out.pinCode))) bad('PIN code must be exactly 6 digits');
    return out;
  }

  private async departmentId(tx: Prisma.TransactionClient, instituteId: string, name?: string): Promise<number | undefined> {
    const n = name?.trim();
    if (!n) return undefined;
    const found = await tx.staffDepartment.findUnique({ where: { institute_id_name: { institute_id: instituteId, name: n } } });
    return (found ?? (await tx.staffDepartment.create({ data: { institute_id: instituteId, name: n } }))).department_id;
  }

  /**
   * Adds a teacher directly: a teaching staff member with the whole teacher form, then pushed to the LMS, which creates the
   * login and emails it. An employee id already in use, or an email already on file, is refused, so nothing is created twice.
   */
  async add(actor: StaffPlatformUser, dto: AddTeacherDto) {
    const instituteId = actor.institute_id;
    const profile = this.cleanProfile(dto.profile);
    if (!EMAIL.test(dto.email)) throw new BadRequestException('A valid email is required: it becomes the teacher\'s login.');
    if (dto.phone && !/^\d{10}$/.test(dto.phone.trim())) throw new BadRequestException('Mobile number must be exactly 10 digits');
    const joined = dto.date_of_joining ? new Date(dto.date_of_joining) : new Date();
    if (Number.isNaN(joined.getTime())) throw new BadRequestException('Join date is not a valid date');

    const member = await this.prisma.$transaction(async (tx) => {
      if (await tx.staffMember.findFirst({ where: { institute_id: instituteId, email: { equals: dto.email, mode: 'insensitive' } } })) throw new ConflictException(`A staff member with email "${dto.email}" already exists`);
      const staff_code = dto.staff_code?.trim() || (await this.numbering.next('STAFF', tx));
      if (dto.staff_code && (await tx.staffMember.findUnique({ where: { institute_id_staff_code: { institute_id: instituteId, staff_code } } }))) throw new ConflictException(`Employee ID ${staff_code} is already in use`);
      const department_id = await this.departmentId(tx, instituteId, dto.department);
      return tx.staffMember.create({
        data: {
          institute_id: instituteId, staff_code, staff_type: 'teaching', full_name: dto.full_name.trim(), department_id, designation: dto.designation?.trim() || 'Teacher',
          employment_type: dto.employment_type ?? (profile.employmentType as string | undefined), email: dto.email.toLowerCase(), phone: dto.phone?.trim() || null,
          date_of_joining: joined, created_by: actor.eddva_user_id, profile: profile as Prisma.InputJsonValue,
        },
      });
    });
    await this.audit.log(actor, { entityType: STAFF_ENTITY.MEMBER, entityId: String(member.staff_id), action: 'create', newStatus: member.status });
    await this.leaveBalances.ensureBalancesForStaffMember(instituteId, member.staff_id, member.staff_type);
    // The LMS gets the teacher in the background; a failure stays pending and is retried.
    this.lmsSync.trigger(member.staff_id);
    return { staff_id: member.staff_id, staff_code: member.staff_code };
  }

  /** Imports rows of the teacher CSV, each added directly. A bad row does not stop the others. */
  async importMany(actor: StaffPlatformUser, records: Record<string, string>[]) {
    const imported: { row: number; email: string; name: string; employeeId: string }[] = [];
    const errors: { row: number; email: string; error: string }[] = [];
    for (let i = 0; i < records.length; i++) {
      const rec = records[i] ?? {};
      const t = (k: string) => (typeof rec[k] === 'string' ? rec[k].trim() : '');
      try {
        if (!t('name')) throw new Error('Name is required');
        if (!t('email')) throw new Error('Email is required');
        const gender = t('gender').toLowerCase();
        if (gender && !['male', 'female', 'other'].includes(gender)) throw new Error('Gender must be Male, Female or Other');
        const profile: Record<string, unknown> = {
          nationalId: t('nationalId'), dob: t('dob'), gender: gender ? gender.toUpperCase() : '', bloodGroup: t('bloodGroup'), maritalStatus: t('maritalStatus'),
          qualification: t('qualification'), degree: t('degree'), specialization: t('specialization'), institute: t('university'), passingYear: t('passingYear'), languages: t('languages'),
          experience: t('experience'), currentAddress: t('address'), city: t('city'), state: t('state'), pinCode: t('pinCode'), emergencyContact: t('emergencyContact'),
        };
        const res = await this.add(actor, { full_name: t('name'), email: t('email'), phone: t('phone') || undefined, department: t('department') || undefined, designation: t('designation') || undefined, date_of_joining: t('joiningDate') || undefined, staff_code: t('employeeId') || undefined, profile });
        imported.push({ row: i + 1, email: t('email'), name: t('name'), employeeId: res.staff_code });
      } catch (err) {
        const m = (err as { response?: { message?: unknown } }).response?.message ?? (err as Error).message;
        errors.push({ row: i + 1, email: t('email') || 'N/A', error: Array.isArray(m) ? m.join('; ') : String(m) });
      }
    }
    return { importedCount: imported.length, failedCount: errors.length, imported, errors };
  }

  /** Teaching staff, for the ERP Teachers page. */
  async list(actor: StaffPlatformUser, q: QueryTeachersDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const search = q.search?.trim();
    const where: Prisma.StaffMemberWhereInput = {
      institute_id: actor.institute_id, staff_type: 'teaching',
      ...(q.status === 'active' ? { status: 'active' as const } : q.status === 'relieved' ? { status: { in: ['resigned', 'terminated'] as ('resigned' | 'terminated')[] } } : {}),
      ...(q.sync === 'pending' || q.sync === 'synced' ? { lms_sync_status: q.sync } : {}),
      ...(search ? { OR: [{ full_name: { contains: search, mode: 'insensitive' } }, { email: { contains: search, mode: 'insensitive' } }, { staff_code: { contains: search, mode: 'insensitive' } }, { phone: { contains: search } }] } : {}),
    };
    const base: Prisma.StaffMemberWhereInput = { institute_id: actor.institute_id, staff_type: 'teaching' };
    const [rows, total, all, waiting] = await Promise.all([
      this.prisma.staffMember.findMany({ where, skip, take, orderBy: { created_at: 'desc' }, include: { department: true } }),
      this.prisma.staffMember.count({ where }),
      this.prisma.staffMember.count({ where: base }),
      this.prisma.staffMember.count({ where: { ...base, lms_sync_status: { not: 'synced' } } }),
    ]);
    const items = rows.map((m) => {
      const p = (m.profile ?? {}) as Record<string, string>;
      return { staff_id: m.staff_id, staff_code: m.staff_code, name: m.full_name, email: m.email, phone: m.phone, designation: m.designation, department: m.department?.name ?? null, status: m.status, photo_url: p.profileImage ?? null, date_of_joining: m.date_of_joining, sync: m.lms_sync_status, sync_error: m.lms_sync_error };
    });
    return { items, meta: buildMeta(total, page, limit), summary: { total: all, in_lms: all - waiting, waiting_for_lms: waiting } };
  }

  private async load(actor: StaffPlatformUser, id: number) {
    const m = await this.prisma.staffMember.findFirst({ where: { staff_id: id, institute_id: actor.institute_id, staff_type: 'teaching' }, include: { department: true } });
    if (!m) throw new NotFoundException(`Teacher #${id} not found`);
    return m;
  }

  /** One teacher with the whole form, for editing. */
  async get(actor: StaffPlatformUser, id: number) {
    const m = await this.load(actor, id);
    return { staff_id: m.staff_id, staff_code: m.staff_code, full_name: m.full_name, email: m.email, phone: m.phone, designation: m.designation, department: m.department?.name ?? null, employment_type: m.employment_type, date_of_joining: m.date_of_joining, status: m.status, sync: m.lms_sync_status, sync_error: m.lms_sync_error, profile: m.profile ?? {} };
  }

  /** Edits a teacher and sends the change (and any new documents) to the LMS. Classes and subjects stay as the LMS has them. */
  async update(actor: StaffPlatformUser, id: number, dto: UpdateTeacherDto) {
    const m = await this.load(actor, id);
    const old = (m.profile ?? {}) as Record<string, unknown>;
    const profile = dto.profile ? this.cleanProfile(dto.profile) : old;
    const oldDocs = (old.documents ?? {}) as Record<string, string>;
    const newDocs = (profile.documents ?? {}) as Record<string, string>;
    const changedDocs = Object.keys(newDocs).filter((n) => newDocs[n] !== oldDocs[n]);
    if (dto.phone && !/^\d{10}$/.test(dto.phone.trim())) throw new BadRequestException('Mobile number must be exactly 10 digits');
    if (dto.email && dto.email.toLowerCase() !== m.email?.toLowerCase() && (await this.prisma.staffMember.findFirst({ where: { institute_id: actor.institute_id, email: { equals: dto.email, mode: 'insensitive' }, NOT: { staff_id: id } } }))) throw new ConflictException(`A staff member with email "${dto.email}" already exists`);

    await this.prisma.$transaction(async (tx) => {
      const department_id = dto.department !== undefined ? await this.departmentId(tx, actor.institute_id, dto.department) : undefined;
      await tx.staffMember.update({
        where: { staff_id: id },
        data: {
          full_name: dto.full_name?.trim(), email: dto.email?.toLowerCase(), phone: dto.phone?.trim(), designation: dto.designation?.trim(), employment_type: dto.employment_type,
          date_of_joining: dto.date_of_joining ? new Date(dto.date_of_joining) : undefined, ...(department_id !== undefined ? { department_id } : {}), profile: profile as Prisma.InputJsonValue,
        },
      });
    });
    await this.audit.log(actor, { entityType: STAFF_ENTITY.MEMBER, entityId: String(id), action: 'update', newStatus: m.status });
    const lms = await this.lmsSync.pushProfile(id, { fields: true, docs: changedDocs });
    return { staff_code: m.staff_code, lms };
  }
}
