import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { FrontOfficePlatformUser } from './front-office-auth.service';
import { PLATFORM_ACCESS_PROPERTY } from '../../platform-auth/platform-access';
import { platformFoActor } from '../common/fo-actor';

export const FrontOfficeUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): FrontOfficePlatformUser => {
    const request = ctx.switchToHttp().getRequest();
    // a platform token (set by the platform guard) gives a platform actor; a module login gives the user it always did
    if (request[PLATFORM_ACCESS_PROPERTY]) return platformFoActor(request);
    return request.frontOfficeUser;
  },
);
