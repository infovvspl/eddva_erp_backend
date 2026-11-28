import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { AttendancePlatformUser } from './attendance-auth.service';
import type { AttendanceRequest } from './attendance-request';

export const AttendanceUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): AttendancePlatformUser => {
    const request = ctx.switchToHttp().getRequest<AttendanceRequest>();
    return request.attendanceUser as AttendancePlatformUser;
  },
);
