import { Module } from '@nestjs/common';
import { AttendanceDynamicRolesController } from './attendance-dynamic-roles.controller';
import { AttendanceDynamicRolesService } from './attendance-dynamic-roles.service';
import { AttendancePermissionsRegistryController } from './attendance-permissions-registry.controller';
import { AttendancePermissionsRegistryService } from './attendance-permissions-registry.service';
import { AttendanceAuthModule } from '../auth/attendance-auth.module';

@Module({
  imports: [AttendanceAuthModule],
  controllers: [
    AttendanceDynamicRolesController,
    AttendancePermissionsRegistryController,
  ],
  providers: [AttendanceDynamicRolesService, AttendancePermissionsRegistryService],
  exports: [AttendanceDynamicRolesService, AttendancePermissionsRegistryService],
})
export class AttendanceRolesPermissionsModule {}
