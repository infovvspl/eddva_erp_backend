import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdmissionInstituteAdminViewOnlyGuard } from '../auth/admission-institute-admin-view-only.guard';
import type { AdmissionPlatformUser } from '../auth/admission-auth.service';
import { AdmissionJwtGuard } from '../auth/admission-jwt.guard';
import { AdmissionPermissionsGuard } from '../auth/admission-permissions.guard';
import { AdmissionUser } from '../auth/admission-user.decorator';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AdmitStudentDto, ImportStudentsDto, QueryAdmittedStudentsDto, UpdateAdmittedStudentDto } from './admission-students.dto';
import { AdmissionStudentsService } from './admission-students.service';

@ApiTags('Admission / Students')
@ApiBearerAuth()
@UseGuards(AdmissionJwtGuard, AdmissionInstituteAdminViewOnlyGuard, AdmissionPermissionsGuard)
@Controller('api/admission/students')
export class AdmissionStudentsController {
  constructor(private readonly svc: AdmissionStudentsService) {}

  @Get()
  @RequirePermission({ resource: 'confirmations', action: 'read' })
  @ApiOperation({ summary: 'Admitted students (confirmed admissions), with LMS sync status' })
  list(@AdmissionUser() user: AdmissionPlatformUser, @Query() q: QueryAdmittedStudentsDto) {
    return this.svc.list(user, q);
  }

  @Post()
  @RequirePermission({ resource: 'confirmations', action: 'create' })
  @ApiOperation({ summary: 'Admit a student directly (same end state as the pipeline\'s confirm): enrollment number, Student Fees record, push to the LMS' })
  admit(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: AdmitStudentDto) {
    return this.svc.admit(user, dto);
  }

  @Post('import')
  @RequirePermission({ resource: 'confirmations', action: 'create' })
  @ApiOperation({ summary: 'Admit many students from the student CSV; a bad row does not stop the others' })
  import(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: ImportStudentsDto) {
    return this.svc.importMany(user, dto.session_id, dto.records);
  }

  @Get(':id')
  @RequirePermission({ resource: 'confirmations', action: 'read' })
  @ApiOperation({ summary: 'One admitted student with the whole form, for editing' })
  get(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.get(user, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'confirmations', action: 'link_student' })
  @ApiOperation({ summary: 'Edit an admitted student; the change is sent to the LMS (class, section and roll number stay as the LMS has them)' })
  update(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateAdmittedStudentDto) {
    return this.svc.update(user, id, dto);
  }
}
