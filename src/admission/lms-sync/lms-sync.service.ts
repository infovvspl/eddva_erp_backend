import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/** Give up automatic retries after this many failed pushes; an admin can still retry manually. */
export const LMS_SYNC_MAX_ATTEMPTS = 10;
const REQUEST_TIMEOUT_MS = 15_000;

export interface LmsSyncOutcome {
  confirmation_id: number;
  status: 'linked' | 'skipped' | 'failed';
  message?: string;
}

/**
 * One-way push of confirmed admissions to the LMS: ERP → LMS, students only.
 * Never throws into the admission flow — a failed push leaves the confirmation
 * `pending` with the error recorded, and the scheduler / admin retry picks it up.
 * The LMS upserts by (institute, enrollment number), so retries are safe.
 */
@Injectable()
export class LmsSyncService {
  private readonly logger = new Logger(LmsSyncService.name);

  constructor(private readonly prisma: PrismaService) {}

  private config() {
    const baseUrl = process.env.LMS_BASE_URL?.replace(/\/+$/, '');
    const key = process.env.INTERNAL_API_KEY;
    const instituteId = process.env.LMS_INSTITUTE_ID?.trim();
    let sectionIdsByProgram: Record<string, string> = {};
    try {
      const parsed = JSON.parse(process.env.LMS_SECTION_IDS_BY_PROGRAM ?? '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        sectionIdsByProgram = Object.fromEntries(
          Object.entries(parsed).flatMap(([program, sectionId]) =>
            typeof sectionId === 'string' && sectionId.trim()
              ? [[program, sectionId.trim()] as [string, string]]
              : [],
          ),
        ) as Record<string, string>;
      }
    } catch {
      this.logger.warn('LMS_SECTION_IDS_BY_PROGRAM is not valid JSON; falling back to LMS name matching');
    }
    return baseUrl && key ? { baseUrl, key, instituteId, sectionIdsByProgram } : null;
  }

  /** Fire-and-forget entry point for the confirm flow. */
  trigger(confirmationId: number): void {
    this.sync(confirmationId).catch((err) =>
      this.logger.error(`LMS sync crashed for #${confirmationId}`, err as Error),
    );
  }

  /** What the LMS needs to know about an admitted student: the same for creating and for updating. */
  private buildPayload(
    c: { confirmed_date: Date; enrollment_number: string; application: { institute_id: string; applicant: any; program: { name: string } } },
    cfg: { instituteId?: string; sectionIdsByProgram: Record<string, string> },
  ) {
    const { applicant, program } = c.application;
    const pf = (applicant.profile ?? {}) as Record<string, string | undefined>;
    return {
      // Prefer the record's own institute_id — for any institute admin
      // provisioned via the LMS↔ERP SSO bridge (src/auth/auth.service.ts
      // ssoLogin()), this now genuinely IS the LMS institute ID, which is
      // what makes one ERP deployment safe to serve multiple schools.
      // LMS_INSTITUTE_ID is now only a fallback, for institutes set up
      // directly in ERP with no such mapping yet.
      instituteId: c.application.institute_id || cfg.instituteId,
      enrollmentNumber: c.enrollment_number,
      name: applicant.name,
      email: applicant.email ?? undefined,
      phone: applicant.phone,
      dob: applicant.dob?.toISOString().slice(0, 10),
      gender: applicant.gender ? applicant.gender.toUpperCase() : undefined,
      address: applicant.address ?? undefined,
      admissionDate: c.confirmed_date.toISOString().slice(0, 10),
      className: program.name,
      // A section picked on the admission form wins; then the per-program map; else the LMS matches class and section names.
      sectionId: pf.sectionId || cfg.sectionIdsByProgram[program.name] || undefined,
      sectionName: pf.sectionName || undefined,
      // The rest of the student form.
      nationalId: pf.nationalId, bloodGroup: pf.bloodGroup, casteCategory: pf.casteCategory, rollNo: pf.rollNo,
      fatherName: pf.fatherName ?? applicant.guardian_name ?? undefined, fatherPhone: pf.fatherPhone,
      motherName: pf.motherName, motherPhone: pf.motherPhone,
      guardianName: pf.guardianName, guardianRelation: pf.guardianRelation, guardianPhone: pf.guardianPhone,
      primaryContact: pf.primaryContact, whatsappNumber: pf.whatsappNumber,
      parentEmail: pf.parentEmail, parentPhone: pf.parentPhone ?? applicant.guardian_contact ?? undefined,
      parentOccupation: pf.parentOccupation, annualIncome: pf.annualIncome,
      city: pf.city, state: pf.state, pinCode: pf.pinCode,
      allergies: pf.allergies, medicalConditions: pf.medicalConditions,
      previousSchoolName: pf.previousSchoolName, previousAdmissionNo: pf.previousAdmissionNo, reasonForTransfer: pf.reasonForTransfer,
      boardName: pf.boardName, boardRegistrationNo: pf.boardRegistrationNo, profileImage: pf.profileImage || applicant.photo_url || undefined,
    };
  }

  async sync(confirmationId: number): Promise<LmsSyncOutcome> {
    const cfg = this.config();
    if (!cfg) {
      return {
        confirmation_id: confirmationId,
        status: 'skipped',
        message: 'LMS_BASE_URL / INTERNAL_API_KEY not configured',
      };
    }

    const c = await this.prisma.admissionConfirmation.findUnique({
      where: { confirmation_id: confirmationId },
      include: {
        application: {
          include: { applicant: true, program: true },
        },
      },
    });
    if (!c || c.status !== 'confirmed' || c.student_link_status !== 'pending') {
      return {
        confirmation_id: confirmationId,
        status: 'skipped',
        message: 'Not a confirmed admission awaiting LMS sync',
      };
    }

    const payload = this.buildPayload(c, cfg);

    try {
      const res = await fetch(`${cfg.baseUrl}/internal/erp/students`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-key': cfg.key,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const body: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail = body?.message?.message ?? body?.message ?? res.statusText;
        throw new Error(`LMS ${res.status}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
      }
      // The LMS global response interceptor wraps controller output in `data`.
      // Accept either shape so this remains compatible with an unwrapped internal API.
      const studentRef = String(body.studentId ?? body.data?.studentId ?? '');
      if (!studentRef) throw new Error('LMS response had no studentId');

      // Guarded like linkStudent(): only a still-pending confirmation is linked.
      await this.prisma.admissionConfirmation.updateMany({
        where: { confirmation_id: confirmationId, student_link_status: 'pending' },
        data: {
          student_ref: studentRef,
          student_link_status: 'linked',
          lms_sync_error: null,
          lms_last_attempt_at: new Date(),
          lms_sync_attempts: { increment: 1 },
        },
      });
      // Uploaded documents follow the student, one request each (they can be large).
      void this.pushProfile(confirmationId, { fields: false, docs: 'all' }).catch(() => undefined);
      return { confirmation_id: confirmationId, status: 'linked' };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`LMS sync failed for #${confirmationId}: ${message}`);
      await this.prisma.admissionConfirmation.update({
        where: { confirmation_id: confirmationId },
        data: {
          lms_sync_error: message.slice(0, 500),
          lms_last_attempt_at: new Date(),
          lms_sync_attempts: { increment: 1 },
        },
      });
      return { confirmation_id: confirmationId, status: 'failed', message };
    }
  }

  private async put(cfg: { baseUrl: string; key: string }, body: Record<string, unknown>): Promise<void> {
    const res = await fetch(`${cfg.baseUrl}/internal/erp/students`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-internal-key': cfg.key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const j: any = await res.json().catch(() => ({}));
      const detail = j?.message?.message ?? j?.message ?? res.statusText;
      throw new Error(`LMS ${res.status}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
    }
  }

  /**
   * Sends an edit made in the ERP to the student's LMS record: the form fields (`fields`) and any uploaded `docs` (names, or
   * 'all'). Class, section and roll number are left out: the LMS owns placement. A failure is remembered (`lms_profile_dirty`
   * and which documents are still to send) and the five-minute sweep retries it.
   */
  async pushProfile(confirmationId: number, opts: { fields?: boolean; docs?: string[] | 'all' } = {}): Promise<'updated' | 'queued' | 'not_linked' | 'skipped'> {
    const cfg = this.config();
    if (!cfg) return 'skipped';
    const c = await this.prisma.admissionConfirmation.findUnique({
      where: { confirmation_id: confirmationId },
      include: { application: { include: { applicant: true, program: true } } },
    });
    if (!c || c.status !== 'confirmed') return 'skipped';
    // Not in the LMS yet: the create push (which uses the latest data) will carry everything.
    if (c.student_link_status !== 'linked') return 'not_linked';

    const pf = (c.application.applicant.profile ?? {}) as Record<string, any>;
    const documents = (pf.documents ?? {}) as Record<string, string>;
    const wanted = opts.docs === 'all' ? Object.keys(documents) : (opts.docs ?? []);
    const pending = new Set<string>(wanted);
    let sendFields = opts.fields ?? true;
    try {
      if (sendFields) {
        const { sectionId: _s, sectionName: _n, rollNo: _r, className: _c, ...rest } = this.buildPayload(c, cfg) as Record<string, unknown>;
        void [_s, _n, _r, _c];
        await this.put(cfg, rest);
        sendFields = false;
      }
      for (const name of [...pending]) {
        const data = documents[name];
        if (data) {
          await this.put(cfg, { instituteId: c.application.institute_id, enrollmentNumber: c.enrollment_number, name: c.application.applicant.name, documents: { [name]: data } });
        }
        pending.delete(name);
      }
      await this.prisma.admissionConfirmation.update({ where: { confirmation_id: confirmationId }, data: { lms_profile_dirty: false, lms_pending_docs: Prisma.DbNull, lms_sync_error: null, lms_last_attempt_at: new Date() } });
      return 'updated';
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`LMS profile push failed for #${confirmationId}: ${message}`);
      const stillPending = new Set<string>([...((c.lms_pending_docs as string[] | null) ?? []), ...pending]);
      await this.prisma.admissionConfirmation.update({
        where: { confirmation_id: confirmationId },
        data: { lms_profile_dirty: sendFields || c.lms_profile_dirty, lms_pending_docs: stillPending.size ? [...stillPending] : Prisma.DbNull, lms_sync_error: message.slice(0, 500), lms_last_attempt_at: new Date() },
      });
      return 'queued';
    }
  }

  /** Retries edits (and documents) the LMS has not received yet. */
  async retryDirty(limit = 50): Promise<number> {
    if (!this.config()) return 0;
    const rows = await this.prisma.admissionConfirmation.findMany({
      where: { status: 'confirmed', student_link_status: 'linked', OR: [{ lms_profile_dirty: true }, { NOT: { lms_pending_docs: { equals: Prisma.DbNull } } }] },
      orderBy: { confirmation_id: 'asc' },
      take: limit,
      select: { confirmation_id: true, lms_profile_dirty: true, lms_pending_docs: true },
    });
    for (const r of rows) await this.pushProfile(r.confirmation_id, { fields: r.lms_profile_dirty, docs: (r.lms_pending_docs as string[] | null) ?? [] });
    return rows.length;
  }

  /** Re-pushes confirmations still waiting for their LMS student. */
  async retryPending(limit = 50): Promise<number> {
    if (!this.config()) return 0;
    const rows = await this.prisma.admissionConfirmation.findMany({
      where: {
        status: 'confirmed',
        student_link_status: 'pending',
        lms_sync_attempts: { lt: LMS_SYNC_MAX_ATTEMPTS },
      },
      orderBy: { confirmation_id: 'asc' },
      take: limit,
      select: { confirmation_id: true },
    });
    for (const r of rows) await this.sync(r.confirmation_id);
    return rows.length;
  }
}
