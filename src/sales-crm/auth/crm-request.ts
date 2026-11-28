import type { Request } from 'express';
import type { CrmPlatformUser } from './crm-auth.service';

/** Express request after CrmJwtGuard has attached the verified user. */
export interface CrmRequest extends Request {
  crmUser?: CrmPlatformUser;
}
