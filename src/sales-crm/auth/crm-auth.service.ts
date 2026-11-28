import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service';
import { requireModuleSecret } from '../../common/utils/module-secret.util';
import { INSTITUTE_ADMIN_ROLE_NAMES } from '../../common/auth/institute-admin-role-names';
import {
  verifyErpToken,
  resolveErpIdentity,
} from '../../common/auth/erp-token.util';
import { hashSessionToken } from '../../common/auth/session-hash.util';

export interface CrmPlatformUser {
  eddva_user_id: string;
  institute_id: string;
  user_name: string;
  user_email?: string;
  user_role: string;
  is_institute_admin: boolean;
  role_id?: number;
  role_name?: string;
  permissions?: unknown;
}

/** Claims of a Sales CRM JWT — untrusted until each field is type-checked. */
interface CrmTokenClaims {
  eddva_user_id?: unknown;
  institute_id?: unknown;
  user_role?: unknown;
  user_email?: unknown;
  user_name?: unknown;
  is_institute_admin?: unknown;
  role_id?: unknown;
  role_name?: unknown;
}

const TOKEN_TTL_SECONDS = 60 * 60 * 24; // 24 hours
/** The salesperson mobile app stays signed in for two weeks; revoking the account still cuts access at once. */
const MOBILE_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 14;

/**
 * CrmAuthService — SSO token validation and Sales CRM JWT issuance.
 * Same independent auth space as Staff/Hostel: users of this module (Crm
 * Officer, Class Teacher, Principal, …) may or may not exist as core `users`
 * rows. Nothing here reads core tables.
 */
@Injectable()
export class CrmAuthService {
  constructor(private readonly prisma: PrismaService) {}

  private get crmJwtSecret(): string {
    return requireModuleSecret('CRM_JWT_SECRET');
  }

  private isAdminRole(role: string): boolean {
    return (INSTITUTE_ADMIN_ROLE_NAMES as readonly string[]).includes(role);
  }

  /** Validate an EDDVA Institute Admin token and exchange it for a Sales CRM JWT. */
  async exchangeSsoToken(eddvaToken: string): Promise<{
    crm_token: string;
    user: CrmPlatformUser;
    redirect: string;
  }> {
    const decoded = verifyErpToken(eddvaToken);
    const { eddva_user_id, institute_id, user_role, user_email, user_name } =
      resolveErpIdentity(decoded);

    const platformUser: CrmPlatformUser = {
      eddva_user_id,
      institute_id,
      user_name,
      user_email,
      user_role,
      is_institute_admin: this.isAdminRole(user_role),
    };

    const crm_token = jwt.sign({ ...platformUser }, this.crmJwtSecret, {
      expiresIn: TOKEN_TTL_SECONDS,
    });

    try {
      await this.prisma.crmSsoSession.create({
        data: {
          institute_id,
          eddva_user_id,
          user_name,
          user_email,
          user_role,
          token_hash: hashSessionToken(crm_token),
          expires_at: new Date(Date.now() + TOKEN_TTL_SECONDS * 1000),
        },
      });
    } catch (err) {
      console.error('Failed to log Sales CRM SSO session:', err);
    }

    return {
      crm_token,
      user: platformUser,
      redirect: '/crm',
    };
  }

  /** Direct login for assigned role users (Sales Manager, Salesperson, etc.). */
  async directLogin(
    usernameOrEmail: string,
    rawPassword: string,
    instituteId?: string,
    client: 'web' | 'mobile' = 'web',
  ): Promise<{
    crm_token: string;
    user: CrmPlatformUser & { role_name: string; permissions: unknown };
  }> {
    // (institute_id, username) is the unique key, so the same username can exist
    // in two institutes. Refuse to guess between them.
    const matches = await this.prisma.crmUserDynamicRole.findMany({
      where: {
        OR: [{ username: usernameOrEmail }, { user_email: usernameOrEmail }],
        is_active: true,
        ...(instituteId ? { institute_id: instituteId } : {}),
      },
      include: { role: true },
      take: 2,
    });

    if (matches.length > 1) {
      throw new BadRequestException(
        'More than one account matches these credentials. Provide institute_id to log in.',
      );
    }
    const assignment = matches[0];
    if (!assignment) {
      throw new UnauthorizedException(
        'Invalid credentials or inactive account',
      );
    }

    const isValid = await bcrypt.compare(rawPassword, assignment.password_hash);
    if (!isValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const platformUser: CrmPlatformUser = {
      eddva_user_id: assignment.eddva_user_id,
      institute_id: assignment.institute_id,
      user_name: assignment.user_name,
      user_email: assignment.user_email ?? undefined,
      user_role: assignment.role.name,
      is_institute_admin: false,
    };

    const crm_token = jwt.sign(
      {
        ...platformUser,
        role_id: assignment.role_id,
        role_name: assignment.role.name,
      },
      this.crmJwtSecret,
      {
        expiresIn:
          client === 'mobile' ? MOBILE_TOKEN_TTL_SECONDS : TOKEN_TTL_SECONDS,
      },
    );

    return {
      crm_token,
      user: {
        ...platformUser,
        role_name: assignment.role.name,
        permissions: assignment.role.permissions,
      },
    };
  }

  /**
   * Verify a Sales CRM JWT (used by CrmJwtGuard). Defensively validates
   * the payload shape so a malformed token fails with 401 rather than crashing
   * a downstream Prisma call with undefined fields.
   */
  verifyCrmToken(token: string): CrmPlatformUser {
    const secret = this.crmJwtSecret;
    try {
      const decoded = jwt.verify(token, secret) as CrmTokenClaims;
      const eddva_user_id = decoded.eddva_user_id;
      const institute_id = decoded.institute_id;
      const user_role =
        typeof decoded.user_role === 'string'
          ? decoded.user_role.toUpperCase()
          : '';

      if (
        typeof eddva_user_id !== 'string' ||
        typeof institute_id !== 'string'
      ) {
        throw new UnauthorizedException(
          'Sales CRM session is missing required user details',
        );
      }

      const user_email =
        typeof decoded.user_email === 'string' ? decoded.user_email : undefined;
      const user_name =
        typeof decoded.user_name === 'string'
          ? decoded.user_name
          : user_email?.split('@')[0] || 'Sales CRM User';

      return {
        eddva_user_id,
        institute_id,
        user_name,
        user_email,
        user_role,
        is_institute_admin:
          decoded.is_institute_admin === true || this.isAdminRole(user_role),
        role_id:
          typeof decoded.role_id === 'number' ? decoded.role_id : undefined,
        role_name:
          typeof decoded.role_name === 'string' ? decoded.role_name : undefined,
      };
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException('Invalid or expired Sales CRM session');
    }
  }
}
