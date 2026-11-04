import { BadRequestException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AdmissionPlatformUser } from '../auth/admission-auth.service';
import { ApplicantsService } from '../applicants/applicants.service';
import { AdmissionAuditService } from '../common/admission-audit.service';
import { ADM_ENTITY } from '../common/admission-entities';
import { AdmissionLookupService } from '../common/admission-lookup.service';
import { AdmissionNumberingService } from '../common/admission-numbering.service';
import { AdmissionSeatsService } from '../common/admission-seats.service';
import { BusinessException } from '../common/business-exception';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { PHONE_REGEX } from '../common/validation';
import { LmsSyncService } from '../lms-sync/lms-sync.service';
import { AdmissionFeeStudentService } from './admission-fee-student.service';
import { AdmitStudentDto, QueryAdmittedStudentsDto, UpdateAdmittedStudentDto } from './admission-students.dto';

/** The form fields kept in the applicant's `profile` (everything the ERP applicant record has no column for). */
const PROFILE_TEXT = [
  'nationalId', 'bloodGroup', 'casteCategory', 'rollNo', 'sectionId', 'sectionName', 'admissionDate',
  'fatherName', 'fatherPhone', 'motherName', 'motherPhone', 'guardianName', 'guardianRelation', 'guardianPhone', 'primaryContact',
  'parentEmail', 'parentPhone', 'whatsappNumber', 'parentOccupation', 'annualIncome',
  'city', 'state', 'pinCode', 'permanentAddress', 'allergies', 'medicalConditions',
  'previousSchoolName', 'previousAdmissionNo', 'reasonForTransfer', 'boardName', 'boardRegistrationNo', 'profileImage',
] as const;
const PHONE10 = /^\d{10}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_DOC_CHARS = 3_000_000; // ~2 MB of file as base64

export interface AdmitResult {
  confirmation_id: number;
  application_number: string;
  enrollment_number: string;
  fee: { class_name: string; academic_year: string; fee_terms: number };
}

@Injectable()
export class AdmissionStudentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: AdmissionLookupService,
    private readonly applicants: ApplicantsService,
    private readonly numbering: AdmissionNumberingService,
    private readonly seats: AdmissionSeatsService,
    private readonly audit: AdmissionAuditService,
    private readonly feeStudents: AdmissionFeeStudentService,
    private readonly lmsSync: LmsSyncService,
  ) {}

  /** Keeps only the known form fields, as short text, and checks the ones with a fixed format (same rules as the LMS form). */
  private cleanProfile(raw: Record<string, unknown> | undefined): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const src = raw ?? {};
    for (const k of PROFILE_TEXT) {
      const v = src[k];
      if (typeof v === 'string' && v.trim() !== '') out[k] = v.trim().slice(0, 500);
    }
    for (const k of ['createParentLogin', 'sendViaSms', 'sendViaEmail'] as const) if (typeof src[k] === 'boolean') out[k] = src[k];
    if (src.documents && typeof src.documents === 'object') {
      const docs: Record<string, string> = {};
      for (const [name, data] of Object.entries(src.documents as Record<string, unknown>)) {
        if (typeof data === 'string' && data.length <= MAX_DOC_CHARS) docs[name.slice(0, 80)] = data;
      }
      if (Object.keys(docs).length) out.documents = docs;
    }
    const bad = (m: string) => { throw new BadRequestException(m); };
    if (out.nationalId && !/^\d{12}$/.test(String(out.nationalId))) bad('Aadhaar must be exactly 12 digits');
    if (out.pinCode && !/^\d{6}$/.test(String(out.pinCode))) bad('PIN code must be exactly 6 digits');
    for (const k of ['fatherPhone', 'motherPhone', 'guardianPhone', 'whatsappNumber', 'parentPhone']) if (out[k] && !PHONE10.test(String(out[k]))) bad(`${k.replace(/([A-Z])/g, ' $1').toLowerCase()} must be exactly 10 digits`);
    if (out.parentEmail && !EMAIL.test(String(out.parentEmail))) bad('Parent email is not valid');
    return out;
  }

  /**
   * Admits one student directly: the same end state as the pipeline's confirm (applicant, application, accepted offer for
   * seat accounting, confirmed admission with an enrollment number, Student Fees record), done in one step. The student
   * is then pushed to the LMS. Nothing is created twice: an enrollment number, or a person already admitted, is refused.
   */
  async admit(actor: AdmissionPlatformUser, dto: AdmitStudentDto): Promise<AdmitResult> {
    const profile = this.cleanProfile(dto.profile);
    const parentPhone = [profile.parentPhone, profile.fatherPhone, profile.motherPhone, profile.guardianPhone].find((p) => typeof p === 'string') as string | undefined;
    const phone = dto.phone?.trim() || parentPhone;
    if (!phone || !PHONE_REGEX.test(phone)) throw new BadRequestException('A valid phone number is required: the student\'s mobile or a parent\'s phone.');
    const primary = String(profile.primaryContact ?? 'father');
    const guardianName = (primary === 'mother' ? profile.motherName : primary === 'guardian' ? profile.guardianName : profile.fatherName) ?? profile.fatherName ?? profile.motherName ?? profile.guardianName;
    const now = new Date();

    let result: AdmitResult & { confirmation_id: number; programName: string };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const session = await this.lookup.session(actor.institute_id, dto.session_id, tx);
        if (session.status === 'closed') throw new BusinessException('SESSION_CLOSED', 'This academic session is closed and no longer admits students.', { session_id: session.session_id });
        const program = await this.lookup.program(actor.institute_id, dto.program_id, tx);

        if (dto.enrollment_number) {
          const clash = await tx.admissionConfirmation.findUnique({ where: { enrollment_number: dto.enrollment_number } });
          if (clash) throw new BusinessException('ENROLLMENT_NUMBER_TAKEN', `Enrollment number ${dto.enrollment_number} is already in use.`, { enrollment_number: dto.enrollment_number }, HttpStatus.CONFLICT);
        }

        const { applicant } = await this.applicants.createOrReuse(tx, actor, {
          name: dto.name, email: dto.email, phone, dob: dto.dob, gender: dto.gender, address: dto.address,
          guardian_name: guardianName as string | undefined, guardian_contact: parentPhone,
        });
        const already = await tx.admissionConfirmation.findFirst({
          where: { status: 'confirmed', application: { applicant_id: applicant.applicant_id, institute_id: actor.institute_id, deleted_at: null } },
          select: { enrollment_number: true },
        });
        if (already) throw new BusinessException('ALREADY_ADMITTED', `${dto.name} is already admitted (enrollment number ${already.enrollment_number}).`, { enrollment_number: already.enrollment_number }, HttpStatus.CONFLICT);

        // Keep the full form with the applicant.
        const documents = profile.documents;
        await tx.admissionApplicant.update({ where: { applicant_id: applicant.applicant_id }, data: { profile: profile as Prisma.InputJsonValue, ...(dto.address ? { address: dto.address } : {}) } });
        void documents;

        // Seats are only counted for programs that set a limit (0 means no limit set).
        if (program.total_seats > 0) await this.seats.lockAndAssertSeatAvailable(tx, program.program_id, session.session_id);

        const application = await tx.admissionApplication.create({
          data: {
            institute_id: actor.institute_id, applicant_id: applicant.applicant_id, session_id: session.session_id, program_id: program.program_id,
            application_number: await this.numbering.next('APPLICATION', tx, now), application_date: now, status: 'admitted', created_by: actor.eddva_user_id,
          },
        });
        // An accepted offer stands in for the pipeline, so seat counts and reports stay right.
        await tx.admissionOffer.create({
          data: { application_id: application.application_id, offer_date: now, offer_expiry_date: now, status: 'accepted', seat_category: 'Direct admission', issued_by: actor.eddva_user_id, responded_by: actor.eddva_user_id, responded_at: now, response_note: 'Admitted directly, without the pipeline.' },
        });
        const enrollmentNumber = dto.enrollment_number ?? (await this.numbering.next('ENROLLMENT', tx, now));
        const confirmation = await tx.admissionConfirmation.create({
          data: { application_id: application.application_id, confirmed_date: now, enrollment_number: enrollmentNumber, confirmed_by: actor.eddva_user_id },
        });
        const fee = await this.feeStudents.ensure(tx, {
          instituteId: actor.institute_id, programName: program.name, academicYear: session.name, name: dto.name, rollNo: profile.rollNo as string | undefined,
          guardianName: guardianName as string | undefined, guardianContact: parentPhone ?? phone, enrollmentNumber,
        });
        return { confirmation_id: confirmation.confirmation_id, application_number: application.application_number, enrollment_number: enrollmentNumber, fee: { class_name: fee.className, academic_year: fee.academicYear, fee_terms: fee.feeTerms }, programName: program.name };
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new BusinessException('ALREADY_EXISTS', 'This student, enrollment number or application already exists.', undefined, HttpStatus.CONFLICT);
      throw err;
    }

    await this.audit.log(actor, {
      entityType: ADM_ENTITY.CONFIRMATION, entityId: String(result.confirmation_id), action: 'direct_admission', newStatus: 'confirmed',
      metadata: { application_number: result.application_number, enrollment_number: result.enrollment_number, program: result.programName },
    });
    // The LMS gets the student in the background; a failure stays pending and is retried.
    this.lmsSync.trigger(result.confirmation_id);
    const { programName: _p, ...out } = result;
    void _p;
    return out;
  }

  /** Imports rows of the student CSV, each admitted directly. A bad row does not stop the others. */
  async importMany(actor: AdmissionPlatformUser, sessionId: number, records: Record<string, string>[]) {
    const programs = await this.prisma.admissionProgram.findMany({ where: { institute_id: actor.institute_id, deleted_at: null }, select: { program_id: true, name: true } });
    const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const byName = new Map(programs.map((p) => [key(p.name), p.program_id]));
    const imported: { row: number; email: string; name: string; enrollmentNo: string }[] = [];
    const errors: { row: number; email: string; error: string }[] = [];
    for (let i = 0; i < records.length; i++) {
      const rec = records[i] ?? {};
      const t = (k: string) => (typeof rec[k] === 'string' ? rec[k].trim() : '');
      try {
        if (!t('name')) throw new Error('Name is required');
        if (!t('email')) throw new Error('Email is required');
        const programId = byName.get(key(t('class')));
        if (!t('class')) throw new Error('Class is required to admit a student');
        if (!programId) throw new Error(`Class "${t('class')}" is not set up in Admission programs`);
        const gender = t('gender').toLowerCase();
        if (gender && !['male', 'female', 'other'].includes(gender)) throw new Error('Gender must be Male, Female or Other');
        const profile: Record<string, unknown> = { sectionName: t('section') || undefined, admissionDate: t('admissionDate') || undefined };
        for (const k of PROFILE_TEXT) if (k !== 'sectionName' && k !== 'admissionDate' && t(k)) profile[k] = t(k);
        const dob = t('dob');
        const res = await this.admit(actor, {
          session_id: sessionId, program_id: programId, name: t('name'), email: t('email').toLowerCase(), phone: t('phone') || undefined,
          dob: dob || undefined, gender: (gender || undefined) as AdmitStudentDto['gender'], address: t('address') || undefined,
          enrollment_number: t('enrollmentNo') || undefined, profile,
        });
        imported.push({ row: i + 1, email: t('email'), name: t('name'), enrollmentNo: res.enrollment_number });
      } catch (err) {
        const body = err instanceof BusinessException ? (err.getResponse() as { message?: string }) : undefined;
        const m = body?.message ?? (err as { response?: { message?: unknown } }).response?.message ?? (err as Error).message;
        errors.push({ row: i + 1, email: t('email') || 'N/A', error: Array.isArray(m) ? m.join('; ') : String(m) });
      }
    }
    return { importedCount: imported.length, failedCount: errors.length, imported, errors };
  }

  private async load(actor: AdmissionPlatformUser, confirmationId: number) {
    const c = await this.prisma.admissionConfirmation.findFirst({
      where: { confirmation_id: confirmationId, status: 'confirmed', application: { institute_id: actor.institute_id, deleted_at: null } },
      include: { application: { include: { applicant: true, program: true, session: true } } },
    });
    if (!c) throw new NotFoundException(`Admitted student #${confirmationId} not found`);
    return c;
  }

  /** One admitted student with the whole form, for editing. */
  async get(actor: AdmissionPlatformUser, confirmationId: number) {
    const c = await this.load(actor, confirmationId);
    const a = c.application.applicant;
    const p = (a.profile ?? {}) as Record<string, unknown>;
    return {
      confirmation_id: c.confirmation_id, enrollment_number: c.enrollment_number, sync: c.student_link_status, sync_error: c.lms_sync_error,
      name: a.name, email: a.email, phone: a.phone, dob: a.dob, gender: a.gender, address: a.address, photo_url: a.photo_url,
      program: { program_id: c.application.program.program_id, name: (p.currentClassName as string) || c.application.program.name },
      session: { session_id: c.application.session.session_id, name: c.application.session.name },
      profile: p,
    };
  }

  /**
   * Edits an admitted student's details and sends the change to the LMS. Class, section and roll number are the LMS's to
   * change (promotion), so an edit here keeps them as they are.
   */
  async update(actor: AdmissionPlatformUser, confirmationId: number, dto: UpdateAdmittedStudentDto) {
    const c = await this.load(actor, confirmationId);
    const a = c.application.applicant;
    const old = (a.profile ?? {}) as Record<string, unknown>;
    const clean = this.cleanProfile(dto.profile);
    const keep = Object.fromEntries(['sectionId', 'sectionName', 'rollNo', 'currentClassName'].filter((k) => old[k] !== undefined).map((k) => [k, old[k]]));
    const profile = { ...clean, ...keep };
    const oldDocs = (old.documents ?? {}) as Record<string, string>;
    const newDocs = (profile.documents ?? {}) as Record<string, string>;
    const changedDocs = Object.keys(newDocs).filter((n) => newDocs[n] !== oldDocs[n]);

    const parentPhone = [profile.parentPhone, profile.fatherPhone, profile.motherPhone, profile.guardianPhone].find((x) => typeof x === 'string') as string | undefined;
    const phone = dto.phone?.trim() || a.phone;
    if (!PHONE_REGEX.test(phone)) throw new BadRequestException('A valid phone number is required.');
    const primary = String(profile.primaryContact ?? 'father');
    const guardianName = ((primary === 'mother' ? profile.motherName : primary === 'guardian' ? profile.guardianName : profile.fatherName) ?? profile.fatherName ?? profile.motherName ?? profile.guardianName ?? a.guardian_name) as string | null | undefined;

    await this.prisma.$transaction(async (tx) => {
      await tx.admissionApplicant.update({
        where: { applicant_id: a.applicant_id },
        data: {
          name: dto.name?.trim() ?? a.name, email: dto.email?.toLowerCase() ?? a.email, phone,
          dob: dto.dob ? new Date(dto.dob) : a.dob, gender: dto.gender ?? a.gender, address: dto.address ?? a.address,
          guardian_name: guardianName ?? null, guardian_contact: parentPhone ?? a.guardian_contact,
          photo_url: (profile.profileImage as string | undefined) ?? a.photo_url, profile: profile as Prisma.InputJsonValue,
        },
      });
      await tx.feeStudent.updateMany({
        where: { institute_id: actor.institute_id, enrollment_number: c.enrollment_number },
        data: { name: dto.name?.trim() ?? a.name, guardian_name: guardianName ?? null, guardian_contact: parentPhone ?? a.guardian_contact },
      });
    });
    await this.audit.log(actor, { entityType: ADM_ENTITY.CONFIRMATION, entityId: String(confirmationId), action: 'student_update', metadata: { enrollment_number: c.enrollment_number, documents_changed: changedDocs.length } });

    // Tell the LMS; if it cannot be reached the edit is kept and retried.
    const lms = await this.lmsSync.pushProfile(confirmationId, { fields: true, docs: changedDocs });
    return { enrollment_number: c.enrollment_number, lms };
  }

  /** Admitted (confirmed) students, for the ERP Students page. */
  async list(actor: AdmissionPlatformUser, q: QueryAdmittedStudentsDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const search = q.search?.trim();
    const where: Prisma.AdmissionConfirmationWhereInput = {
      status: 'confirmed',
      ...(q.sync === 'pending' || q.sync === 'linked' ? { student_link_status: q.sync } : {}),
      application: {
        institute_id: actor.institute_id, deleted_at: null,
        ...(q.program_id ? { program_id: q.program_id } : {}), ...(q.session_id ? { session_id: q.session_id } : {}),
        ...(search ? { applicant: { OR: [{ name: { contains: search, mode: 'insensitive' } }, { email: { contains: search, mode: 'insensitive' } }, { phone: { contains: search } }] } } : {}),
      },
      ...(search ? { OR: undefined } : {}),
    };
    if (search) {
      // An enrollment number search too.
      where.OR = [{ enrollment_number: { contains: search, mode: 'insensitive' } }, { application: { is: { institute_id: actor.institute_id, deleted_at: null, applicant: { OR: [{ name: { contains: search, mode: 'insensitive' } }, { email: { contains: search, mode: 'insensitive' } }, { phone: { contains: search } }] } } } }];
      delete (where.application as Prisma.AdmissionApplicationWhereInput).applicant;
    }
    const base: Prisma.AdmissionConfirmationWhereInput = { status: 'confirmed', application: { institute_id: actor.institute_id, deleted_at: null } };
    const [rows, total, all, pending] = await Promise.all([
      this.prisma.admissionConfirmation.findMany({
        where, skip, take, orderBy: { confirmed_date: 'desc' },
        include: { application: { select: { application_number: true, applicant: true, program: { select: { program_id: true, name: true } }, session: { select: { session_id: true, name: true } } } } },
      }),
      this.prisma.admissionConfirmation.count({ where }),
      this.prisma.admissionConfirmation.count({ where: base }),
      this.prisma.admissionConfirmation.count({ where: { ...base, student_link_status: 'pending' } }),
    ]);
    const items = rows.map((c) => {
      const a = c.application.applicant;
      const p = (a.profile ?? {}) as Record<string, string>;
      return {
        confirmation_id: c.confirmation_id, enrollment_number: c.enrollment_number, confirmed_date: c.confirmed_date, application_number: c.application.application_number,
        name: a.name, email: a.email, phone: a.phone, gender: a.gender, dob: a.dob, photo_url: a.photo_url ?? p.profileImage ?? null,
        guardian_name: a.guardian_name, roll_no: p.rollNo ?? null, section_name: p.sectionName ?? null,
        program: { ...c.application.program, name: p.currentClassName || c.application.program.name }, session: c.application.session,
        sync: c.student_link_status, sync_error: c.lms_sync_error,
      };
    });
    return { items, meta: buildMeta(total, page, limit), summary: { total: all, in_lms: all - pending, waiting_for_lms: pending } };
  }
}
