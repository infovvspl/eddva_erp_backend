import { SetMetadata } from '@nestjs/common';

export const CRM_PERMISSIONS_KEY = 'crm_permissions';

export interface CrmPermissionRequirement {
  resource: string;
  action: string;
}

/**
 * @RequirePermission({ resource: 'leads', action: 'mark' })
 * Specifies the required resource and action pair to access a Crm
 * endpoint.
 */
export const RequirePermission = (requirement: CrmPermissionRequirement) =>
  SetMetadata(CRM_PERMISSIONS_KEY, [requirement]);

/**
 * @RequirePermissions({ resource: 'students', action: 'read' }, ...)
 * Allows specifying multiple resource & action requirements — ALL must be held.
 */
export const RequirePermissions = (
  ...requirements: CrmPermissionRequirement[]
) => SetMetadata(CRM_PERMISSIONS_KEY, requirements);
