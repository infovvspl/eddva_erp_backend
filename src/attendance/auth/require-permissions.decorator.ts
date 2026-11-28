import { SetMetadata } from '@nestjs/common';

export const ATTENDANCE_PERMISSIONS_KEY = 'attendance_permissions';

export interface AttendancePermissionRequirement {
  resource: string;
  action: string;
}

/**
 * @RequirePermission({ resource: 'student_attendance', action: 'mark' })
 * Specifies the required resource and action pair to access a Attendance
 * endpoint.
 */
export const RequirePermission = (requirement: AttendancePermissionRequirement) =>
  SetMetadata(ATTENDANCE_PERMISSIONS_KEY, [requirement]);

/**
 * @RequirePermissions({ resource: 'students', action: 'read' }, ...)
 * Allows specifying multiple resource & action requirements — ALL must be held.
 */
export const RequirePermissions = (
  ...requirements: AttendancePermissionRequirement[]
) => SetMetadata(ATTENDANCE_PERMISSIONS_KEY, requirements);
