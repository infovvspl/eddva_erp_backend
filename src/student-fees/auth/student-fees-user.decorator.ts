import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { FeeRequest } from './student-fees-request';
import { PLATFORM_ACCESS_PROPERTY } from '../../platform-auth/platform-access';
import { platformFeeActor } from '../common/fee-actor';

export const FeeUser = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest<FeeRequest>();
  // a platform token (set by the platform guard) gives a platform actor; a module login gives the user it always did
  if ((req as unknown as Record<string, unknown>)[PLATFORM_ACCESS_PROPERTY]) return platformFeeActor(req);
  return req.feeUser;
});
