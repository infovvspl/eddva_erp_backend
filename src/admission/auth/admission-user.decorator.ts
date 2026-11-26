import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { AdmissionPlatformUser } from './admission-auth.service';
import type { AdmissionRequest } from './admission-request';
import { PLATFORM_ACCESS_PROPERTY } from '../../platform-auth/platform-access';
import { platformAdmActor } from '../common/adm-actor';

export const AdmissionUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): AdmissionPlatformUser => {
    const request = ctx.switchToHttp().getRequest<AdmissionRequest>();
    // a platform token (set by the platform guard) gives a platform actor; a module login gives the user it always did
    if ((request as unknown as Record<string, unknown>)[PLATFORM_ACCESS_PROPERTY]) return platformAdmActor(request);
    return request.admissionUser as AdmissionPlatformUser;
  },
);
