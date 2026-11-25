import { Controller, Get, Post, Patch, Body, Param, Query, ParseIntPipe, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam } from '@nestjs/swagger';
import { FeeStudentsService } from './fee-students.service';
import { CreateFeeStudentDto, UpdateFeeStudentDto, QueryFeeStudentDto } from './dto/student.dto';
import { StudentFeesJwtGuard } from '../auth/student-fees-jwt.guard';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { FeeActor } from '../common/fee-actor';
import { FeeUser } from '../auth/student-fees-user.decorator';

@ApiTags('Student Fees / Students')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(StudentFeesJwtGuard))
@Controller('api/student-fees/students')
export class FeeStudentsController {
  constructor(private readonly svc: FeeStudentsService) {}

  @RequirePlatformPermission('erp.fees.student.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  @Post()
  @ApiOperation({ summary: 'Add a student to a class' })
  create(@FeeUser() actor: FeeActor, @Body() dto: CreateFeeStudentDto) {
    return this.svc.create(actor, dto);
  }

  @RequirePlatformPermission('erp.fees.student.view', { scope: 'branch', anyBranch: true })
  @Get()
  @ApiOperation({ summary: 'List students, filterable by class/search' })
  findAll(@FeeUser() actor: FeeActor, @Query() query: QueryFeeStudentDto) {
    return this.svc.findAll(actor, query);
  }

  @RequirePlatformPermission('erp.fees.student.view', { scope: 'branch', anyBranch: true })
  @Get(':id')
  @ApiOperation({ summary: 'Get a student by id' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@FeeUser() actor: FeeActor, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(actor, id);
  }

  @RequirePlatformPermission('erp.fees.student.manage', { scope: 'branch', anyBranch: true })
  @Patch(':id')
  @ApiOperation({ summary: 'Update a student (including moving between classes)' })
  @ApiParam({ name: 'id', example: 1 })
  update(@FeeUser() actor: FeeActor, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateFeeStudentDto) {
    return this.svc.update(actor, id, dto);
  }
}
