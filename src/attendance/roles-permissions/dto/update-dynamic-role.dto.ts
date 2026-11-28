import { PartialType } from '@nestjs/swagger';
import { CreateAttendanceDynamicRoleDto } from './create-dynamic-role.dto';

export class UpdateAttendanceDynamicRoleDto extends PartialType(
  CreateAttendanceDynamicRoleDto,
) {}
