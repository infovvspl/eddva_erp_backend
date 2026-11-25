import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { StaffPlatformUser } from './staff-auth.service';
import type { StaffRequest } from './staff-request';
import { PLATFORM_ACCESS_PROPERTY } from '../../platform-auth/platform-access';
import { platformHrActor } from '../common/hr-actor';

export const StaffUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): StaffPlatformUser => {
    const request = ctx.switchToHttp().getRequest<StaffRequest>();
    // a platform token (set by the platform guard) gives a platform actor; a module login gives the user it always did
    if ((request as unknown as Record<string, unknown>)[PLATFORM_ACCESS_PROPERTY]) return platformHrActor(request);
    return request.staffUser as StaffPlatformUser;
  },
);
