import { Controller, Get, Post, Patch, Delete, Body, Param, Query, ParseIntPipe, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam } from '@nestjs/swagger';
import { FeeClassesService } from './fee-classes.service';
import { CreateFeeClassDto, UpdateFeeClassDto, QueryFeeClassDto } from './dto/class.dto';
import { StudentFeesJwtGuard } from '../auth/student-fees-jwt.guard';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import type { FeeActor } from '../common/fee-actor';
import { FeeUser } from '../auth/student-fees-user.decorator';

@ApiTags('Student Fees / Classes')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(StudentFeesJwtGuard))
@Controller('api/student-fees/classes')
export class FeeClassesController {
  constructor(private readonly svc: FeeClassesService) {}

  @RequirePlatformPermission('erp.fees.config.manage', { scope: 'all' })
  @Post()
  @ApiOperation({ summary: 'Create a class/grade for an academic year' })
  create(@FeeUser() actor: FeeActor, @Body() dto: CreateFeeClassDto) {
    return this.svc.create(actor.institute_id, dto);
  }

  @RequirePlatformPermission('erp.fees.student.view', { scope: 'branch', anyBranch: true })
  @Get()
  @ApiOperation({ summary: 'List classes, optionally filtered by academic year' })
  findAll(@FeeUser() actor: FeeActor, @Query() query: QueryFeeClassDto) {
    return this.svc.findAll(actor.institute_id, query);
  }

  @RequirePlatformPermission('erp.fees.student.view', { scope: 'branch', anyBranch: true })
  @Get(':id')
  @ApiOperation({ summary: 'Get a class by id' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@FeeUser() actor: FeeActor, @Param('id', ParseIntPipe) id: number) {
    return this.svc.findOne(actor.institute_id, id);
  }

  @RequirePlatformPermission('erp.fees.config.manage', { scope: 'all' })
  @Patch(':id')
  @ApiOperation({ summary: 'Rename a class' })
  @ApiParam({ name: 'id', example: 1 })
  update(@FeeUser() actor: FeeActor, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateFeeClassDto) {
    return this.svc.update(actor.institute_id, id, dto);
  }

  @RequirePlatformPermission('erp.fees.config.manage', { scope: 'all' })
  @Delete(':id')
  @ApiOperation({ summary: 'Delete a class (only if it has no students or fee structures)' })
  @ApiParam({ name: 'id', example: 1 })
  remove(@FeeUser() actor: FeeActor, @Param('id', ParseIntPipe) id: number) {
    return this.svc.remove(actor.institute_id, id);
  }
}
