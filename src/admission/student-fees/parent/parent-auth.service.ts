import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as jwt from 'jsonwebtoken';
import { PrismaService } from '../../../prisma/prisma.service';
import { requireModuleSecret } from '../../../common/utils/module-secret.util';
import { AdmissionPlatformUser } from '../../auth/admission-auth.service';
import { ParentChangePasswordDto, ParentLoginDto } from '../dto/parent.dto';

export interface ParentIdentity {
  parent_id: number;
  institute_id: string;
  name: string;
  username: string;
  must_change_password: boolean;
}

const TOKEN_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

/** Same message for "no such login" and "wrong password" so the response never confirms which logins exist. */
const BAD_CREDENTIALS = 'Invalid username or password';

/**
 * Parent / guardian sign-in for the fee portal.
 *
 * Parent tokens are signed with a key DERIVED from the Admission secret
 * (`<secret>:parent`), so a parent token can never verify as a staff token and a
 * staff token can never verify as a parent token — even though both live in the
 * same module. Every request also re-reads the account, so deactivating a
 * parent takes effect at once rather than when the token expires.
 */
@Injectable()
export class ParentAuthService {
  constructor(private readonly prisma: PrismaService) {}

  private get secret(): string {
    return `${requireModuleSecret('ADMISSION_JWT_SECRET')}:parent`;
  }

  async login(dto: ParentLoginDto) {
    const username = dto.username.trim().toLowerCase();
    const matches = await this.prisma.admissionParentAccount.findMany({
      where: { username, ...(dto.institute_id ? { institute_id: dto.institute_id } : {}) },
      take: 2,
    });
    if (matches.length > 1) {
      throw new BadRequestException('This login exists at more than one school. Enter the school (institute) id to continue.');
    }
    const account = matches[0];
    // Compare against a dummy hash for unknown logins so timing does not reveal which logins exist.
    const hash = account?.password_hash ?? '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi';

    if (account?.locked_until && account.locked_until.getTime() > Date.now()) {
      throw new ForbiddenException('Too many failed attempts. Please try again in a few minutes.');
    }
    const ok = await bcrypt.compare(dto.password, hash);
    if (!account || !account.is_active || !ok) {
      if (account && account.is_active) {
        const attempts = account.failed_attempts + 1;
        await this.prisma.admissionParentAccount.update({
          where: { parent_id: account.parent_id },
          data: {
            failed_attempts: attempts >= MAX_FAILED_ATTEMPTS ? 0 : attempts,
            locked_until: attempts >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + LOCK_MINUTES * 60_000) : undefined,
          },
        });
      }
      throw new UnauthorizedException(BAD_CREDENTIALS);
    }

    await this.prisma.admissionParentAccount.update({
      where: { parent_id: account.parent_id },
      data: { failed_attempts: 0, locked_until: null, last_login_at: new Date() },
    });
    const identity = this.identityOf(account);
    return { parent_token: this.sign(identity), parent: identity };
  }

  private identityOf(a: { parent_id: number; institute_id: string; name: string; username: string; must_change_password: boolean }): ParentIdentity {
    return {
      parent_id: a.parent_id,
      institute_id: a.institute_id,
      name: a.name,
      username: a.username,
      must_change_password: a.must_change_password,
    };
  }

  private sign(p: ParentIdentity): string {
    return jwt.sign({ kind: 'parent', parent_id: p.parent_id, institute_id: p.institute_id }, this.secret, { expiresIn: TOKEN_TTL_SECONDS });
  }

  /** Verifies the token and returns the CURRENT state of the account. */
  async authenticate(token: string): Promise<ParentIdentity> {
    let claims: { kind?: unknown; parent_id?: unknown; institute_id?: unknown };
    try {
      claims = jwt.verify(token, this.secret) as typeof claims;
    } catch {
      throw new UnauthorizedException('Invalid or expired session. Please sign in again.');
    }
    if (claims.kind !== 'parent' || typeof claims.parent_id !== 'number' || typeof claims.institute_id !== 'string') {
      throw new UnauthorizedException('Invalid session');
    }
    const account = await this.prisma.admissionParentAccount.findFirst({
      where: { parent_id: claims.parent_id, institute_id: claims.institute_id, is_active: true },
    });
    if (!account) throw new UnauthorizedException('This account is no longer active.');
    return this.identityOf(account);
  }

  async changePassword(parent: ParentIdentity, dto: ParentChangePasswordDto) {
    const account = await this.prisma.admissionParentAccount.findUniqueOrThrow({ where: { parent_id: parent.parent_id } });
    if (!(await bcrypt.compare(dto.current_password, account.password_hash))) {
      throw new BadRequestException('Your current password is not correct.');
    }
    if (dto.current_password === dto.new_password) {
      throw new BadRequestException('Choose a password different from the current one.');
    }
    await this.prisma.admissionParentAccount.update({
      where: { parent_id: parent.parent_id },
      data: { password_hash: await bcrypt.hash(dto.new_password, 10), must_change_password: false },
    });
    const identity = { ...parent, must_change_password: false };
    return { parent_token: this.sign(identity), parent: identity };
  }

  /** A parent may only ever touch the students linked to them; anything else is "not found", never "forbidden", so ids cannot be probed. */
  async assertLinked(parent: ParentIdentity, confirmationId: number): Promise<void> {
    const link = await this.prisma.admissionParentStudent.findFirst({
      where: { parent_id: parent.parent_id, confirmation_id: confirmationId, confirmation: { status: 'confirmed' } },
      select: { id: true },
    });
    if (!link) throw new NotFoundException('Student not found');
  }

  /** The synthetic staff-shaped identity that parent-initiated actions (online payments) are recorded under. */
  asActor(parent: ParentIdentity): AdmissionPlatformUser {
    return {
      eddva_user_id: `PARENT:${parent.parent_id}`,
      institute_id: parent.institute_id,
      user_name: `${parent.name} (parent)`,
      user_role: 'PARENT',
      is_institute_admin: false,
    };
  }
}
