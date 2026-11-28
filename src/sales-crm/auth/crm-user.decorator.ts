import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { PLATFORM_ACCESS_PROPERTY } from '../../platform-auth/platform-access';
import { platformCrmActor } from '../common/crm-actor';
import type { CrmActor } from '../common/crm-actor';
import type { CrmRequest } from './crm-request';

export const CrmUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): CrmActor => {
    const request = ctx.switchToHttp().getRequest<CrmRequest>();
    // a platform token (set by the platform guard) gives a platform actor; a module login gives the user it always did
    if ((request as unknown as Record<string, unknown>)[PLATFORM_ACCESS_PROPERTY]) return platformCrmActor(request);
    return request.crmUser as CrmActor;
  },
);
