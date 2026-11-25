import { OmitType, PartialType } from '@nestjs/swagger';
import { CreateRouteDto } from './create-route.dto';

export class UpdateRouteDto extends PartialType(OmitType(CreateRouteDto, ['branch_id'] as const)) {}
