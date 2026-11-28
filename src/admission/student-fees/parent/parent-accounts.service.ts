import { randomInt } from 'crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../../prisma/prisma.service';
import { AdmissionPlatformUser } from '../../auth/admission-auth.service';
import { AdmissionAuditService } from '../../common/admission-audit.service';
import { ADM_ENTITY } from '../../common/admission-entities';
import { BusinessException } from '../../common/business-exception';
import { buildMeta, parsePagination } from '../../common/pagination.util';
import { FeeLookupService } from '../common/fee-lookup.service';
import { CreateParentAccountDto, LinkParentStudentDto, QueryParentAccountDto, UpdateParentAccountDto } from '../dto/parent.dto';

// No 0/O/1/l/I: a temporary password is read out or copied by hand.
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';

export function generateTemporaryPassword(length = 10): string {
  const pick = (set: string) => set[randomInt(set.length)];
  const chars = [pick(LETTERS), pick(DIGITS)];
  const all = LETTERS + DIGITS;
  while (chars.length < length) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

const INCLUDE = {
  students: {
    include: {
      confirmation: {
        select: {
          confirmation_id: true,
          enrollment_number: true,
          status: true,
          application: { select: { applicant: { select: { name: true } }, program: { select: { name: true } } } },
        },
      },
    },
  },
} satisfies Prisma.AdmissionParentAccountInclude;

type AccountWithStudents = Prisma.AdmissionParentAccountGetPayload<{ include: typeof INCLUDE }>;

/** Never expose the hash or lock internals to the staff UI. */
function present(a: AccountWithStudents) {
  const { password_hash: _hash, failed_attempts: _failed, ...rest } = a;
  void _hash;
  void _failed;
  return {
    ...rest,
    students: a.students.map((s) => ({
      confirmation_id: s.confirmation_id,
      enrollment_number: s.confirmation.enrollment_number,
      admission_status: s.confirmation.status,
      student_name: s.confirmation.application.applicant.name,
      program: s.confirmation.application.program.name,
    })),
  };
}

/** Staff-side management of parent logins: create, link, reset, deactivate. */
@Injectable()
export class ParentAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: FeeLookupService,
    private readonly audit: AdmissionAuditService,
  ) {}

  /**
   * Creates a parent login and links it to the given students. If that login
   * already exists the students are simply added to it (siblings) and the
   * password is left alone. The temporary password is returned ONCE.
   */
  async create(actor: AdmissionPlatformUser, dto: CreateParentAccountDto) {
    const inst = actor.institute_id;
    const username = (dto.username || dto.phone || dto.email || '').trim().toLowerCase();
    if (username.length < 3) throw new BusinessException('USERNAME_REQUIRED', 'Give a login name, phone number or email for the parent.');
    for (const id of dto.confirmation_ids) {
      const s = await this.lookup.student(inst, id);
      if (s.status !== 'confirmed') throw new BusinessException('ADMISSION_CANCELLED', `Student ${s.enrollment_number}'s admission has been cancelled.`);
    }

    const existing = await this.prisma.admissionParentAccount.findUnique({ where: { institute_id_username: { institute_id: inst, username } } });
    let temporaryPassword: string | null = null;
    let parentId: number;
    if (existing) {
      parentId = existing.parent_id;
    } else {
      temporaryPassword = generateTemporaryPassword();
      const created = await this.prisma.admissionParentAccount.create({
        data: {
          institute_id: inst,
          username,
          name: dto.name,
          phone: dto.phone || null,
          email: dto.email?.toLowerCase() || null,
          password_hash: await bcrypt.hash(temporaryPassword, 10),
          created_by: actor.eddva_user_id,
        },
      });
      parentId = created.parent_id;
    }
    await this.prisma.admissionParentStudent.createMany({
      data: dto.confirmation_ids.map((confirmation_id) => ({ parent_id: parentId, confirmation_id })),
      skipDuplicates: true,
    });
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.PARENT_ACCOUNT,
      entityId: String(parentId),
      action: existing ? 'link_students' : 'create',
      metadata: { username, confirmation_ids: dto.confirmation_ids },
    });
    return { account: await this.findOne(inst, parentId), created: !existing, username, temporary_password: temporaryPassword };
  }

  async findAll(instituteId: string, q: QueryParentAccountDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const search = q.search?.trim();
    const where: Prisma.AdmissionParentAccountWhereInput = {
      institute_id: instituteId,
      students: q.confirmation_id ? { some: { confirmation_id: q.confirmation_id } } : undefined,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { username: { contains: search, mode: 'insensitive' } },
              { phone: { contains: search } },
              { email: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.admissionParentAccount.findMany({ where, include: INCLUDE, orderBy: { parent_id: 'desc' }, skip, take }),
      this.prisma.admissionParentAccount.count({ where }),
    ]);
    return { data: rows.map(present), pagination: buildMeta(total, page, limit) };
  }

  async findOne(instituteId: string, id: number) {
    const row = await this.prisma.admissionParentAccount.findFirst({ where: { parent_id: id, institute_id: instituteId }, include: INCLUDE });
    if (!row) throw new NotFoundException(`Parent account #${id} not found`);
    return present(row);
  }

  async update(actor: AdmissionPlatformUser, id: number, dto: UpdateParentAccountDto) {
    await this.findOne(actor.institute_id, id);
    await this.prisma.admissionParentAccount.update({
      where: { parent_id: id },
      data: { name: dto.name, phone: dto.phone, email: dto.email?.toLowerCase(), is_active: dto.is_active },
    });
    await this.audit.log(actor, { entityType: ADM_ENTITY.PARENT_ACCOUNT, entityId: String(id), action: dto.is_active === false ? 'deactivate' : 'update', metadata: { ...dto } });
    return this.findOne(actor.institute_id, id);
  }

  /** New temporary password; clears any lockout and forces a change at next sign-in. */
  async resetPassword(actor: AdmissionPlatformUser, id: number) {
    await this.findOne(actor.institute_id, id);
    const temporaryPassword = generateTemporaryPassword();
    await this.prisma.admissionParentAccount.update({
      where: { parent_id: id },
      data: { password_hash: await bcrypt.hash(temporaryPassword, 10), must_change_password: true, failed_attempts: 0, locked_until: null },
    });
    await this.audit.log(actor, { entityType: ADM_ENTITY.PARENT_ACCOUNT, entityId: String(id), action: 'reset_password' });
    return { parent_id: id, temporary_password: temporaryPassword };
  }

  async link(actor: AdmissionPlatformUser, id: number, dto: LinkParentStudentDto) {
    await this.findOne(actor.institute_id, id);
    const student = await this.lookup.student(actor.institute_id, dto.confirmation_id);
    if (student.status !== 'confirmed') throw new BusinessException('ADMISSION_CANCELLED', 'This student\'s admission has been cancelled.');
    try {
      await this.prisma.admissionParentStudent.create({ data: { parent_id: id, confirmation_id: dto.confirmation_id } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictException('This student is already linked to the parent.');
      throw err;
    }
    await this.audit.log(actor, { entityType: ADM_ENTITY.PARENT_ACCOUNT, entityId: String(id), action: 'link_student', metadata: { confirmation_id: dto.confirmation_id } });
    return this.findOne(actor.institute_id, id);
  }

  async unlink(actor: AdmissionPlatformUser, id: number, confirmationId: number) {
    await this.findOne(actor.institute_id, id);
    const r = await this.prisma.admissionParentStudent.deleteMany({ where: { parent_id: id, confirmation_id: confirmationId } });
    if (r.count === 0) throw new NotFoundException('That student is not linked to this parent.');
    await this.audit.log(actor, { entityType: ADM_ENTITY.PARENT_ACCOUNT, entityId: String(id), action: 'unlink_student', metadata: { confirmation_id: confirmationId } });
    return this.findOne(actor.institute_id, id);
  }
}
