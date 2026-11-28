import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { CrmPlatformUser } from './crm-auth.service';
import type { CrmRequest } from './crm-request';

export const CrmUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): CrmPlatformUser => {
    const request = ctx.switchToHttp().getRequest<CrmRequest>();
    return request.crmUser as CrmPlatformUser;
  },
);
