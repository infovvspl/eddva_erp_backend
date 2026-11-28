import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { AttendanceAuthService } from './attendance-auth.service';
import type { AttendanceRequest } from './attendance-request';

@Injectable()
export class AttendanceJwtGuard implements CanActivate {
  constructor(private readonly authService: AttendanceAuthService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AttendanceRequest>();
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      throw new UnauthorizedException(
        'Missing Authorization header. Please log in.',
      );
    }

    const [bearer, token] = authHeader.split(' ');
    if (bearer !== 'Bearer' || !token) {
      throw new UnauthorizedException(
        'Invalid Authorization format. Must be "Bearer <token>".',
      );
    }

    req.attendanceUser = this.authService.verifyAttendanceToken(token);
    return true;
  }
}
