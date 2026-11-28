import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AttendanceRequest } from './attendance-request';
import {
  ATTENDANCE_PERMISSIONS_KEY,
  AttendancePermissionRequirement,
} from './require-permissions.decorator';
import {
  AttendanceAccessService,
  isAttendanceAdmin,
} from '../common/attendance-access.service';

@Injectable()
export class AttendancePermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: AttendanceAccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<
      AttendancePermissionRequirement[]
    >(ATTENDANCE_PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);

    if (!required || required.length === 0) {
      return true;
    }

    const user = context.switchToHttp().getRequest<AttendanceRequest>().attendanceUser;
    if (!user) return true; // AttendanceJwtGuard handles unauthenticated requests
    if (isAttendanceAdmin(user)) return true;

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
