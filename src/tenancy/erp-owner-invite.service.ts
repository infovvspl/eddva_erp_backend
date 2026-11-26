import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

/** How long an owner invite link works. */
export const OWNER_INVITE_TTL_MS = 72 * 60 * 60 * 1000;
export const OWNER_INVITE_PURPOSE = 'owner_invite';
/** The ERP's institute admin role (AuthService gives it every permission). */
export const OWNER_ROLE_NAME = 'INSTITUTE_ADMIN';

export interface ErpOwnerInvite {
  state: 'issued' | 'accepted';
  email: string;
  /** The one-time link; a secret (never logged or stored; only its SHA-256 is kept). */
  link: string | null;
  expiresAt: string | null;
  userCreated: boolean;
}

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

/**
 * Owner decision 23 Nov 2026: the owner of a NEW institute gets into the ERP on day one (until one login, T3 P10/P11).
 * Makes the institute's INSTITUTE_ADMIN role and the owner's user if they are missing, with NO usable password, and a
 * one-time link (72 h) to the ERP web's set-password page. ONLY ADDS:
 *  - an e-mail of another institute's user is a 409 (that user is never touched);
 *  - a user of this institute that already existed (made by hand, with a password) is never given a link: "accepted";
 *  - a new call ends the previous link (its expiry is set to now) and makes a new one.
 */
@Injectable()
export class ErpOwnerInviteService {
  constructor(private readonly prisma: PrismaService) {}

  /** null when the ERP does not have this platform tenant (yet). */
  async invite(
    platformTenantId: string,
    input: { email: string; name: string },
  ): Promise<ErpOwnerInvite | null> {
    const webUrl = (process.env.ERP_WEB_URL ?? '').trim().replace(/\/+$/, '');
    if (!webUrl)
      throw new ServiceUnavailableException(
        'ERP_WEB_URL is not set, so no set-password link can be made.',
      );
    const tenant = await this.prisma.erpTenant.findUnique({
      where: { platform_tenant_id: platformTenantId },
    });
    if (!tenant) return null;
    const instituteId = tenant.institute_id;
    const email = input.email.trim().toLowerCase();

    return this.prisma.$transaction(async (tx) => {
      const role =
        (await tx.role.findFirst({
          where: { instituteId, roleName: OWNER_ROLE_NAME },
        })) ??
        (await tx.role.create({
          data: {
            instituteId,
            roleName: OWNER_ROLE_NAME,
            description: 'Institute owner (made by onboarding)',
          },
        }));

      let user = await tx.user.findUnique({ where: { email } });
      let userCreated = false;
      if (user && user.instituteId !== instituteId) {
        throw new ConflictException(
          'This e-mail belongs to an ERP user of another institute. Nothing was changed.',
        );
      }
      if (!user) {
        // no usable password: a random one nobody knows (the owner sets theirs from the link)
        user = await tx.user.create({
          data: {
            instituteId,
            name: input.name.trim(),
            email,
            passwordHash: await bcrypt.hash(
              randomBytes(32).toString('hex'),
              10,
            ),
            roleId: role.id,
          },
        });
        userCreated = true;
      }

      const tokens = await tx.erpPasswordToken.findMany({
        where: { user_id: user.id, purpose: OWNER_INVITE_PURPOSE },
      });
      const neverInvited = tokens.length === 0 && !userCreated;
      if (tokens.some((t) => t.used_at) || neverInvited) {
        // the owner already set a password, or the account existed before (with its own password): never touched
        return {
          state: 'accepted',
          email,
          link: null,
          expiresAt: null,
          userCreated: false,
        };
      }

      const now = new Date();
      await tx.erpPasswordToken.updateMany({
        where: {
          user_id: user.id,
          purpose: OWNER_INVITE_PURPOSE,
          used_at: null,
          expires_at: { gt: now },
        },
        data: { expires_at: now },
      });
      const token = randomBytes(32).toString('hex');
      const expiresAt = new Date(now.getTime() + OWNER_INVITE_TTL_MS);
      await tx.erpPasswordToken.create({
        data: {
          token_hash: hashToken(token),
          user_id: user.id,
          purpose: OWNER_INVITE_PURPOSE,
          expires_at: expiresAt,
        },
      });
      return {
        state: 'issued',
        email,
        link: `${webUrl}/set-password?token=${token}`,
        expiresAt: expiresAt.toISOString(),
        userCreated,
      };
    });
  }

  /** The ERP web's set-password page: a valid, unused, unexpired link sets the user's password once. */
  async setPassword(
    token: string,
    password: string,
  ): Promise<{ message: string }> {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token))
      throw new BadRequestException('This link is invalid, used or expired.');
    if (
      typeof password !== 'string' ||
      password.length < 8 ||
      password.length > 128
    ) {
      throw new BadRequestException(
        'The password must be 8 to 128 characters.',
      );
    }
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.erpPasswordToken.findUnique({
        where: { token_hash: hashToken(token) },
      });
      if (!row || row.used_at || row.expires_at <= now)
        throw new BadRequestException('This link is invalid, used or expired.');
      const user = await tx.user.findUnique({ where: { id: row.user_id } });
      if (!user || user.status !== 'ACTIVE')
        throw new BadRequestException('This link is invalid, used or expired.');
      // used first, conditionally: two submissions at once cannot both set a password
      const claimed = await tx.erpPasswordToken.updateMany({
        where: { id: row.id, used_at: null },
        data: { used_at: now },
      });
      if (claimed.count !== 1)
        throw new BadRequestException('This link is invalid, used or expired.');
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash: await bcrypt.hash(password, 10) },
      });
      return { message: 'Your ERP password is set. You can sign in now.' };
    });
  }
}
