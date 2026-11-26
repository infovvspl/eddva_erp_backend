import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { HostelPlatformUser } from './hostel-auth.service';
import { PLATFORM_ACCESS_PROPERTY } from '../../platform-auth/platform-access';
import { platformHoActor } from '../common/ho-actor';
import type { HostelRequest } from './hostel-request';

export const HostelUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): HostelPlatformUser => {
    const request = ctx.switchToHttp().getRequest<HostelRequest>();
    // a platform token (set by the platform guard) gives a platform actor; a module login gives the user it always did
    if ((request as unknown as Record<string, unknown>)[PLATFORM_ACCESS_PROPERTY]) return platformHoActor(request);
    return request.hostelUser as HostelPlatformUser;
  },
);
