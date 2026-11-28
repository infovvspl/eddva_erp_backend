import type { Request } from 'express';
import type { AttendancePlatformUser } from './attendance-auth.service';

/** Express request after AttendanceJwtGuard has attached the verified user. */
export interface AttendanceRequest extends Request {
  attendanceUser?: AttendancePlatformUser;
}
