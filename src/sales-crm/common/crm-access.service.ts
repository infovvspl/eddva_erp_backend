import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CrmPlatformUser } from '../auth/crm-auth.service';
import { INSTITUTE_ADMIN_ROLE_NAMES } from '../../common/auth/institute-admin-role-names';
import type { CrmActor } from './crm-actor';

/**
 * The checks the CRM services make inside a request (beyond the route's own permission), and the contract key that answers each on a
 * platform sign-in. A pair that is not here is not available on a platform sign-in (the module's own login only).
 */
const PLATFORM_KEY: Record<string, string> = {
  'leads:read': 'erp.sales.lead.view',
  'leads:create': 'erp.sales.lead.manage',
  'leads:update': 'erp.sales.lead.manage',
  'leads:delete': 'erp.sales.lead.manage',
  'leads:import': 'erp.sales.lead.manage',
  'leads:assign': 'erp.sales.lead.assign',
  'leads:convert': 'erp.sales.lead.convert',
  'leads:reopen': 'erp.sales.lead.reopen',
  'leads:merge': 'erp.sales.lead.merge',
  'customers:read': 'erp.sales.customer.view',
  'customers:create': 'erp.sales.customer.manage',
  'customers:update': 'erp.sales.customer.manage',
  'customers:delete': 'erp.sales.customer.manage',
  'contacts:read': 'erp.sales.contact.view',
  'activities:read': 'erp.sales.activity.view',
  'activities:create': 'erp.sales.activity.manage',
  'activities:update': 'erp.sales.activity.manage',
  'activities:delete': 'erp.sales.activity.manage',
  'tasks:read': 'erp.sales.task.view',
  'tasks:create': 'erp.sales.task.manage',
  'tasks:update': 'erp.sales.task.manage',
  'tasks:complete': 'erp.sales.task.manage',
  'tasks:assign': 'erp.sales.task.assign',
  'sales:read': 'erp.sales.sale.view',
  'sales:create': 'erp.sales.sale.manage',
  'sales:update': 'erp.sales.sale.manage',
  'sales:cancel': 'erp.sales.sale.manage',
  'commissions:read': 'erp.sales.commission.view',
  'commissions:calculate': 'erp.sales.commission.calculate',
  'commissions:approve': 'erp.sales.commission.approve',
  'commissions:pay': 'erp.sales.commission.pay',
  'team:read': 'erp.sales.team.view',
  'team:manage': 'erp.sales.team.manage',
  'targets:read': 'erp.sales.target.view',
  'targets:manage': 'erp.sales.target.manage',
  'field_location:view': 'erp.sales.field.location',
  'field_visits:read': 'erp.sales.field.view',
  'field_visits:review': 'erp.sales.field.review',
  'field_rules:manage': 'erp.sales.field.manage',
  'reports:read': 'erp.sales.report.view',
  'reports:export': 'erp.sales.report.view',
  'dashboard:read': 'erp.sales.dashboard.view',
};

interface PermissionRule {
  resource: string;
  actions: string[];
}

export function isCrmAdmin(actor: CrmPlatformUser): boolean {
  // On a platform sign-in a person who can give leads to others works at manager level: what they can see is still bounded by their
  // branches (CrmCoreService.visibility), and every route still needs its own key.
  const platform = actor as CrmActor;
  if (platform.platform) return platform.can?.('erp.sales.lead.assign') === true;
  return (
    actor.is_institute_admin ||
    INSTITUTE_ADMIN_ROLE_NAMES.includes(
      actor.user_role as (typeof INSTITUTE_ADMIN_ROLE_NAMES)[number],
    )
  );
}

/**
 * Resolves the acting Sales CRM user's permission matrix.
 *
 * Always re-reads the live, active assignment (institute_id + eddva_user_id)
 * and its current role definition — never the `role_id`/`permissions`
 * embedded in the JWT. Those claims can be up to 24h old, so trusting them
 * would let a revoked, deactivated or re-roled user keep their old access
 * until the token expires. No live assignment → no permissions.
 */
@Injectable()
export class CrmAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async getPermissionRules(
    actor: CrmPlatformUser,
  ): Promise<{ rules: PermissionRule[]; roleName: string }> {
    const assignment = await this.prisma.crmUserDynamicRole.findFirst({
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
    actor: CrmPlatformUser,
    resource: string,
    action: string,
  ): Promise<boolean> {
    const platform = actor as CrmActor;
    if (platform.platform) {
      const key = PLATFORM_KEY[`${resource}:${action}`];
      return key !== undefined && platform.can?.(key) === true;
    }
    if (isCrmAdmin(actor)) return true;
    const { rules } = await this.getPermissionRules(actor);
    return rules.some(
      (rule) =>
        rule &&
        rule.resource === resource &&
        Array.isArray(rule.actions) &&
        rule.actions.includes(action),
    );
  }

  /** For checks that depend on request data, beyond what @RequirePermission can express. */
  async assertPermission(
    actor: CrmPlatformUser,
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
