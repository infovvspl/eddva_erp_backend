import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { TransportPlatformUser } from './transport-auth.service';
import { PLATFORM_ACCESS_PROPERTY } from '../../platform-auth/platform-access';
import { platformTrActor } from '../common/tr-actor';

export const TransportUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): TransportPlatformUser => {
    const request = ctx.switchToHttp().getRequest();
    // a platform token (set by the platform guard) gives a platform actor; a module login gives the user it always did
    if (request[PLATFORM_ACCESS_PROPERTY]) return platformTrActor(request);
    return request.transportUser;
  },
);
