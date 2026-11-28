import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { PLATFORM_ACCESS_PROPERTY } from '../../platform-auth/platform-access';
import { platformAttActor } from '../common/att-actor';
import type { AttActor } from '../common/att-actor';
import type { AttendanceRequest } from './attendance-request';

export const AttendanceUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): AttActor => {
    const request = ctx.switchToHttp().getRequest<AttendanceRequest>();
    // a platform token (set by the platform guard) gives a platform actor; a module login gives the user it always did
    if ((request as unknown as Record<string, unknown>)[PLATFORM_ACCESS_PROPERTY]) return platformAttActor(request);
    return request.attendanceUser as AttActor;
  },
);
