import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AdmissionPlatformUser } from '../auth/admission-auth.service';
import { INSTITUTE_ADMIN_ROLE_NAMES } from '../../common/auth/institute-admin-role-names';
import type { AdmActor } from './adm-actor';

/** The checks a service makes inside a handler, as platform keys. Anything not listed is refused for a platform token (fails closed). */
const PLATFORM_KEY_FOR: Record<string, string> = {
  'applications.review': 'erp.admission.application.review',
  'interviews.read': 'erp.admission.interview.view',
};

interface PermissionRule {
  resource: string;
  actions: string[];
}

export function isAdmissionAdmin(actor: AdmissionPlatformUser): boolean {
  return (
    actor.is_institute_admin ||
    INSTITUTE_ADMIN_ROLE_NAMES.includes(
      actor.user_role as (typeof INSTITUTE_ADMIN_ROLE_NAMES)[number],
    )
  );
}

/**
 * Resolves the acting Admission user's permission matrix.
 *
 * Always re-reads the live, active assignment (institute_id + eddva_user_id)
 * and its current role definition — never the `role_id`/`permissions`
 * embedded in the JWT. Those claims can be up to 24h old, so trusting them
 * would let a revoked, deactivated or re-roled user keep their old access
 * until the token expires. No live assignment → no permissions.
 */
@Injectable()
export class AdmissionAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async getPermissionRules(
    actor: AdmissionPlatformUser,
  ): Promise<{ rules: PermissionRule[]; roleName: string }> {
    const assignment = await this.prisma.admissionUserDynamicRole.findFirst({
      where: {
        institute_id: actor.institute_id,
        eddva_user_id: actor.eddva_user_id,
        is_active: true,
      },
      include: { role: true },
    });

    if (!assignment) {
      return { rules: [], roleName: actor.role_name || 'Unassigned' };
    }

    const rules = Array.isArray(assignment.role.permissions)
      ? (assignment.role.permissions as unknown as PermissionRule[])
      : [];
    return { rules, roleName: assignment.role.name };
  }

  async hasPermission(
    actor: AdmissionPlatformUser,
    resource: string,
    action: string,
  ): Promise<boolean> {
    const platform = actor as AdmActor;
    if (platform.platform) {
      const key = PLATFORM_KEY_FOR[`${resource}.${action}`];
      return key !== undefined && platform.can?.(key) === true;
    }
    if (isAdmissionAdmin(actor)) return true;
    const { rules } = await this.getPermissionRules(actor);
    return rules.some(
      (rule) =>
        rule &&
        rule.resource === resource &&
        Array.isArray(rule.actions) &&
        rule.actions.includes(action),
    );
  }

  /** For checks that depend on request data (e.g. the target status), beyond what @RequirePermission can express. */
  async assertPermission(
    actor: AdmissionPlatformUser,
    resource: string,
    action: string,
    message?: string,
  ): Promise<void> {
    if (!(await this.hasPermission(actor, resource, action))) {
      throw new ForbiddenException(
        message ??
          `Forbidden: you lack the '${action}' permission on '${resource}'`,
      );
    }
  }
}
