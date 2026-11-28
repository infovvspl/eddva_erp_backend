import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { AdmissionJwtGuard } from '../../auth/admission-jwt.guard';
import { AdmissionInstituteAdminViewOnlyGuard } from '../../auth/admission-institute-admin-view-only.guard';
import { AdmissionPermissionsGuard } from '../../auth/admission-permissions.guard';
import { RequirePermission } from '../../auth/require-permissions.decorator';
import { AdmissionUser } from '../../auth/admission-user.decorator';
import type { AdmissionPlatformUser } from '../../auth/admission-auth.service';
import {
  BranchesService,
  FeeCategoriesService,
  InstallmentPlansService,
  StudentFeeStructuresService,
} from './fee-config.services';
import { FeeSettingsService } from './fee-settings.service';
import {
  CreateBranchDto,
  CreateFeeCategoryDto,
  CreateInstallmentPlanDto,
  CreateStudentFeeStructureDto,
  QueryBranchDto,
  QueryFeeCategoryDto,
  QueryInstallmentPlanDto,
  QueryStudentFeeStructureDto,
  UpdateBranchDto,
  UpdateFeeCategoryDto,
  UpdateFeeSettingsDto,
  UpdateInstallmentPlanDto,
  UpdateStudentFeeStructureDto,
} from '../dto/config.dto';

const GUARDS = [AdmissionJwtGuard, AdmissionInstituteAdminViewOnlyGuard, AdmissionPermissionsGuard] as const;

@ApiTags('Admission / Branches')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/branches')
export class BranchesController {
  constructor(private readonly svc: BranchesService) {}

  @Post()
  @RequirePermission({ resource: 'branches', action: 'create' })
  @ApiOperation({ summary: 'Create a branch / campus' })
  create(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: CreateBranchDto) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'branches', action: 'read' })
  @ApiOperation({ summary: 'List branches' })
  findAll(@AdmissionUser() user: AdmissionPlatformUser, @Query() q: QueryBranchDto) {
    return this.svc.findAll(user.institute_id, q);
  }

  @Get(':id')
  @RequirePermission({ resource: 'branches', action: 'read' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(user.institute_id, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'branches', action: 'update' })
  @ApiParam({ name: 'id', example: 1 })
  update(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateBranchDto) {
    return this.svc.update(user, id, dto);
  }
}

@ApiTags('Admission / Fee Categories')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/student-fees/categories')
export class FeeCategoriesController {
  constructor(private readonly svc: FeeCategoriesService) {}

  @Post()
  @RequirePermission({ resource: 'fee_categories', action: 'create' })
  @ApiOperation({ summary: 'Create a fee category (tuition, admission, examination, transportation, hostel, library, activity, miscellaneous)' })
  create(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: CreateFeeCategoryDto) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'fee_categories', action: 'read' })
  findAll(@AdmissionUser() user: AdmissionPlatformUser, @Query() q: QueryFeeCategoryDto) {
    return this.svc.findAll(user.institute_id, q);
  }

  @Get(':id')
  @RequirePermission({ resource: 'fee_categories', action: 'read' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(user.institute_id, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'fee_categories', action: 'update' })
  @ApiParam({ name: 'id', example: 1 })
  update(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateFeeCategoryDto) {
    return this.svc.update(user, id, dto);
  }
}

@ApiTags('Admission / Installment Plans')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/student-fees/installment-plans')
export class InstallmentPlansController {
  constructor(private readonly svc: InstallmentPlansService) {}

  @Post()
  @RequirePermission({ resource: 'student_fee_structures', action: 'create' })
  @ApiOperation({ summary: 'Create an installment plan for an academic year (percentages must total 100)' })
  create(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: CreateInstallmentPlanDto) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'student_fee_structures', action: 'read' })
  findAll(@AdmissionUser() user: AdmissionPlatformUser, @Query() q: QueryInstallmentPlanDto) {
    return this.svc.findAll(user.institute_id, q);
  }

  @Get(':id')
  @RequirePermission({ resource: 'student_fee_structures', action: 'read' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(user.institute_id, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'student_fee_structures', action: 'update' })
  @ApiParam({ name: 'id', example: 1 })
  update(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateInstallmentPlanDto) {
    return this.svc.update(user, id, dto);
  }
}

@ApiTags('Admission / Student Fee Structures')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/student-fees/structures')
export class StudentFeeStructuresController {
  constructor(private readonly svc: StudentFeeStructuresService) {}

  @Post()
  @RequirePermission({ resource: 'student_fee_structures', action: 'create' })
  @ApiOperation({ summary: 'Add a fee line for a branch, a class or a single student in an academic year' })
  create(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: CreateStudentFeeStructureDto) {
    return this.svc.create(user, dto);
  }

  @Get()
  @RequirePermission({ resource: 'student_fee_structures', action: 'read' })
  findAll(@AdmissionUser() user: AdmissionPlatformUser, @Query() q: QueryStudentFeeStructureDto) {
    return this.svc.findAll(user.institute_id, q);
  }

  @Get('preview')
  @RequirePermission({ resource: 'student_fee_structures', action: 'read' })
  @ApiOperation({ summary: 'What a student would be billed in an academic year, and which fee line each category comes from' })
  preview(
    @AdmissionUser() user: AdmissionPlatformUser,
    @Query('confirmation_id', ParseIntPipe) confirmationId: number,
    @Query('session_id', ParseIntPipe) sessionId: number,
  ) {
    return this.svc.preview(user.institute_id, confirmationId, sessionId);
  }

  @Get(':id')
  @RequirePermission({ resource: 'student_fee_structures', action: 'read' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(user.institute_id, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'student_fee_structures', action: 'update' })
  @ApiParam({ name: 'id', example: 1 })
  update(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateStudentFeeStructureDto) {
    return this.svc.update(user, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'student_fee_structures', action: 'delete' })
  @ApiOperation({ summary: 'Delete a fee line that has not produced any charges' })
  @ApiParam({ name: 'id', example: 1 })
  remove(@AdmissionUser() user: AdmissionPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.remove(user, id);
  }
}

@ApiTags('Admission / Fee Settings')
@ApiBearerAuth()
@UseGuards(...GUARDS)
@Controller('api/admission/student-fees/settings')
export class FeeSettingsController {
  constructor(private readonly svc: FeeSettingsService) {}

  @Get()
  @RequirePermission({ resource: 'fee_settings', action: 'read' })
  @ApiOperation({ summary: 'Late-fee rules, payment switches, reminder schedule, receipt text' })
  get(@AdmissionUser() user: AdmissionPlatformUser) {
    return this.svc.get(user.institute_id);
  }

  @Patch()
  @RequirePermission({ resource: 'fee_settings', action: 'update' })
  update(@AdmissionUser() user: AdmissionPlatformUser, @Body() dto: UpdateFeeSettingsDto) {
    return this.svc.update(user, dto);
  }
}
