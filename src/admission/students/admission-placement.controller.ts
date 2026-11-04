import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { InternalKeyGuard } from '../../auth/platform/internal-key.guard';
import { AdmissionPlacementService, PlacementInput } from './admission-placement.service';

/** The LMS tells the ERP where students sit now (server to server, shared internal key). */
@Controller('internal/lms/students')
@UseGuards(InternalKeyGuard)
export class AdmissionPlacementController {
  constructor(private readonly svc: AdmissionPlacementService) {}

  @Post('placement')
  placement(@Body() body: { instituteId: string; students: PlacementInput[] }) {
    return this.svc.apply(String(body?.instituteId ?? ''), Array.isArray(body?.students) ? body.students.slice(0, 1000) : []);
  }
}
