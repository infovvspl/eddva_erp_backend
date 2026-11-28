import { PartialType } from '@nestjs/swagger';
import { CreateCrmDynamicRoleDto } from './create-dynamic-role.dto';

export class UpdateCrmDynamicRoleDto extends PartialType(
  CreateCrmDynamicRoleDto,
) {}
