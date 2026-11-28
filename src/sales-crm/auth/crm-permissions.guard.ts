import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { CrmRequest } from './crm-request';
import {
  CRM_PERMISSIONS_KEY,
  CrmPermissionRequirement,
} from './require-permissions.decorator';
import { CrmAccessService, isCrmAdmin } from '../common/crm-access.service';

@Injectable()
export class CrmPermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: CrmAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<
      CrmPermissionRequirement[]
    >(CRM_PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);

    if (!required || required.length === 0) {
      return true;
    }

    const user = context.switchToHttp().getRequest<CrmRequest>().crmUser;
    if (!user) return true; // CrmJwtGuard handles unauthenticated requests
    if (isCrmAdmin(user)) return true;

    const { rules, roleName } = await this.access.getPermissionRules(user);

    for (const requirement of required) {
      const hasPermission = rules.some(
        (rule) =>
          rule &&
          typeof rule === 'object' &&
          rule.resource === requirement.resource &&
          Array.isArray(rule.actions) &&
          rule.actions.includes(requirement.action),
      );

      if (!hasPermission) {
        throw new ForbiddenException(
          `Forbidden: Your assigned role '${roleName}' lacks required permission '${requirement.action}' on resource '${requirement.resource}'`,
        );
      }
    }

    return true;
  }
}
