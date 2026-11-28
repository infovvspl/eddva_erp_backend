import { Module } from '@nestjs/common';
import { AttendanceAuthController } from './attendance-auth.controller';
import { AttendanceAuthService } from './attendance-auth.service';
import { AttendanceJwtGuard } from './attendance-jwt.guard';
import { AttendancePermissionsGuard } from './attendance-permissions.guard';
import { AttendanceAccessService } from '../common/attendance-access.service';

@Module({
  controllers: [AttendanceAuthController],
  providers: [
    AttendanceAuthService,
    AttendanceJwtGuard,
    AttendancePermissionsGuard,
    AttendanceAccessService,
  ],
  exports: [
    AttendanceAuthService,
    AttendanceJwtGuard,
    AttendancePermissionsGuard,
    AttendanceAccessService,
  ],
})
export class AttendanceAuthModule {}
