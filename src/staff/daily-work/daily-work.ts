import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, NotFoundException, Param, ParseIntPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { requireInstituteId } from '../../common/utils/require-institute.util';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import { PrismaService } from '../../prisma/prisma.service';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { StaffInstituteAdminViewOnlyGuard } from '../auth/staff-institute-admin-view-only.guard';
import { StaffJwtGuard } from '../auth/staff-jwt.guard';
import { StaffPermissionsGuard } from '../auth/staff-permissions.guard';
import { StaffUser } from '../auth/staff-user.decorator';
import type { HrActor } from '../common/hr-actor';
import { staffScopeOf } from '../common/hr-actor';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
export const indiaDay = (at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(at);

export class DailyReportDto {
  @IsString() @IsNotEmpty() @MaxLength(4000) summary: string;
  @IsOptional() @IsString() @MaxLength(2000) blockers?: string;
  /** Today, or yesterday for a report written the next morning. */
  @IsOptional() @Matches(DATE) report_date?: string;
}
export class ReviewDto {
  @IsOptional() @IsString() @MaxLength(2000) comment?: string;
}
export class CreateTaskDto {
  @IsInt() staff_id: number;
  @IsString() @IsNotEmpty() @MaxLength(200) title: string;
  @IsOptional() @IsString() @MaxLength(2000) details?: string;
  @IsOptional() @Matches(DATE) due_date?: string;
}
export class TaskStatusDto {
  @IsIn(['open', 'in_progress', 'done', 'cancelled']) status: 'open' | 'in_progress' | 'done' | 'cancelled';
}
export class DayQueryDto {
  @IsOptional() @Matches(DATE) date?: string;
}

/**
 * Daily reports and tasks along the reporting line in the Staff directory (`reporting_to_id`). A person writes their own report;
 * their senior (only the DIRECT one) reads and reviews it and gives them tasks; the person updates the task. Everything is limited
 * to the institute, and nobody can reach someone who does not report to them.
 */
@Injectable()
export class DailyWorkService {
  constructor(private readonly prisma: PrismaService) {}

  /** The signed-in person's own Staff record. */
  async self(actor: HrActor) {
    const institute_id = requireInstituteId(actor.institute_id);
    const own = (actor as { self_staff_id?: number }).self_staff_id;
    const ref = actor.eddva_user_id;
    const staff = await this.prisma.staffMember.findFirst({
      where: own
        ? { institute_id, staff_id: own, status: 'active' }
        : { institute_id, status: 'active', lms_user_id: { in: [ref, ref.slice(ref.indexOf(':') + 1)] } },
      select: { staff_id: true, full_name: true, reporting_to_id: true },
    });
    if (!staff) throw new ForbiddenException('Your sign-in is not matched to a staff record. Ask HR to link it.');
    return { institute_id, ...staff };
  }

  private async teamOf(institute_id: string, seniorId: number) {
    return this.prisma.staffMember.findMany({
      where: { institute_id, reporting_to_id: seniorId, status: 'active' },
      select: { staff_id: true, full_name: true, designation: true },
      orderBy: { full_name: 'asc' },
    });
  }

  /** Who I am, whom I report to, and who reports to me. */
  async me(actor: HrActor) {
    const me = await this.self(actor);
    const senior = me.reporting_to_id
      ? await this.prisma.staffMember.findFirst({ where: { institute_id: me.institute_id, staff_id: me.reporting_to_id }, select: { full_name: true } })
      : null;
    return { staff_id: me.staff_id, name: me.full_name, reports_to: senior?.full_name ?? null, team: await this.teamOf(me.institute_id, me.staff_id) };
  }

  async myReports(actor: HrActor) {
    const me = await this.self(actor);
    return this.prisma.staffDailyReport.findMany({ where: { institute_id: me.institute_id, staff_id: me.staff_id }, orderBy: { report_date: 'desc' }, take: 31 });
  }

  /** One report per day; it can be corrected until the senior has reviewed it. */
  async submit(actor: HrActor, dto: DailyReportDto, now = new Date()) {
    const me = await this.self(actor);
    const today = indiaDay(now);
    const yesterday = indiaDay(new Date(now.getTime() - 86_400_000));
    const date = dto.report_date ?? today;
    if (date !== today && date !== yesterday) throw new BadRequestException('A report can be written for today or yesterday only');
    const key = { institute_id: me.institute_id, staff_id: me.staff_id, report_date: day(date) };
    const existing = await this.prisma.staffDailyReport.findFirst({ where: key });
    if (existing?.reviewed_at) throw new BadRequestException('This report has been reviewed and can no longer be changed');
    const data = { summary: dto.summary.trim(), blockers: dto.blockers?.trim() || null, submitted_at: now };
    return existing
      ? this.prisma.staffDailyReport.update({ where: { report_id: existing.report_id }, data })
      : this.prisma.staffDailyReport.create({ data: { ...key, ...data } });
  }

  /** My direct reports' day: each of them, with their report or none, so a missing report is visible. */
  async teamDay(actor: HrActor, date: string | undefined, now = new Date()) {
    const me = await this.self(actor);
    const on = date ?? indiaDay(now);
    const team = await this.teamOf(me.institute_id, me.staff_id);
    const reports = await this.prisma.staffDailyReport.findMany({
      where: { institute_id: me.institute_id, report_date: day(on), staff_id: { in: team.map((t) => t.staff_id) } },
    });
    const byStaff = new Map(reports.map((r) => [r.staff_id, r]));
    return { date: on, team: team.map((t) => ({ ...t, report: byStaff.get(t.staff_id) ?? null })) };
  }

  async review(actor: HrActor, reportId: number, dto: ReviewDto) {
    const me = await this.self(actor);
    const report = await this.prisma.staffDailyReport.findFirst({ where: { report_id: reportId, institute_id: me.institute_id } });
    const mine = report && (await this.teamOf(me.institute_id, me.staff_id)).some((t) => t.staff_id === report.staff_id);
    if (!mine) throw new NotFoundException('Report not found');
    return this.prisma.staffDailyReport.update({
      where: { report_id: reportId },
      data: { reviewed_by: me.staff_id, reviewed_at: new Date(), review_comment: dto.comment?.trim() || null },
    });
  }

  async assign(actor: HrActor, dto: CreateTaskDto) {
    const me = await this.self(actor);
    if (!(await this.teamOf(me.institute_id, me.staff_id)).some((t) => t.staff_id === dto.staff_id)) {
      throw new ForbiddenException('You can give tasks only to people who report to you');
    }
    return this.prisma.staffTask.create({
      data: {
        institute_id: me.institute_id, assigned_to: dto.staff_id, assigned_by: me.staff_id, title: dto.title.trim(),
        details: dto.details?.trim() || null, due_date: dto.due_date ? day(dto.due_date) : null,
      },
    });
  }

  /** `mine`: given to me. `given`: what I gave others. */
  async tasks(actor: HrActor, which: 'mine' | 'given') {
    const me = await this.self(actor);
    const rows = await this.prisma.staffTask.findMany({
      where: { institute_id: me.institute_id, ...(which === 'mine' ? { assigned_to: me.staff_id } : { assigned_by: me.staff_id }) },
      orderBy: [{ status: 'asc' }, { due_date: 'asc' }, { task_id: 'desc' }],
      take: 300,
    });
    const people = await this.prisma.staffMember.findMany({
      where: { institute_id: me.institute_id, staff_id: { in: [...new Set(rows.flatMap((r) => [r.assigned_to, r.assigned_by]))] } },
      select: { staff_id: true, full_name: true },
    });
    const name = new Map(people.map((p) => [p.staff_id, p.full_name]));
    return rows.map((r) => ({ ...r, assigned_to_name: name.get(r.assigned_to) ?? null, assigned_by_name: name.get(r.assigned_by) ?? null }));
  }

  /** The person doing it moves it along; only the person who gave it can cancel it. */
  async setTaskStatus(actor: HrActor, taskId: number, dto: TaskStatusDto) {
    const me = await this.self(actor);
    const task = await this.prisma.staffTask.findFirst({ where: { task_id: taskId, institute_id: me.institute_id, OR: [{ assigned_to: me.staff_id }, { assigned_by: me.staff_id }] } });
    if (!task) throw new NotFoundException('Task not found');
    if (task.status === 'cancelled') throw new BadRequestException('This task was cancelled');
    if (dto.status === 'cancelled' ? task.assigned_by !== me.staff_id : task.assigned_to !== me.staff_id) {
      throw new ForbiddenException(dto.status === 'cancelled' ? 'Only the person who gave the task can cancel it' : 'Only the person doing the task can update it');
    }
    return this.prisma.staffTask.update({ where: { task_id: taskId }, data: { status: dto.status, completed_at: dto.status === 'done' ? new Date() : null } });
  }

  /** HR oversight: one day's reports, inside the caller's branches. */
  async allReports(actor: HrActor, date: string | undefined, now = new Date()) {
    const institute_id = requireInstituteId(actor.institute_id);
    const staff = await this.prisma.staffMember.findMany({ where: { AND: [{ institute_id }, staffScopeOf(actor)] }, select: { staff_id: true, full_name: true, designation: true } });
    const byId = new Map(staff.map((s) => [s.staff_id, s]));
    const rows = await this.prisma.staffDailyReport.findMany({
      where: { institute_id, report_date: day(date ?? indiaDay(now)), staff_id: { in: [...byId.keys()] } },
      orderBy: { submitted_at: 'asc' },
    });
    return rows.map((r) => ({ ...r, full_name: byId.get(r.staff_id)?.full_name ?? null, designation: byId.get(r.staff_id)?.designation ?? null }));
  }
}

/**
 * A person's own work. There is no "my own work" permission in the contracts, and a Staff route takes a Staff/HR key: this uses
 * `erp.hr.leave.apply`, the HR module's "my own request" key. Office staff and branch and central admins hold it; the Teacher
 * role does NOT, so a teacher on the platform sign-in cannot use these until the contracts give them such a key.
 */
const SELF = ['erp.hr.leave.apply', { scope: 'branch', anyBranch: true }] as const;

@ApiTags('Staff / My work')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(StaffJwtGuard))
@Controller('api/staff/my-work')
export class MyWorkController {
  constructor(private readonly svc: DailyWorkService) {}

  @Get()
  @RequirePlatformPermission(...SELF)
  me(@StaffUser() actor: HrActor) {
    return this.svc.me(actor);
  }

  @Get('reports')
  @RequirePlatformPermission(...SELF)
  reports(@StaffUser() actor: HrActor) {
    return this.svc.myReports(actor);
  }

  @Put('reports')
  @RequirePlatformPermission(...SELF)
  submit(@StaffUser() actor: HrActor, @Body() dto: DailyReportDto) {
    return this.svc.submit(actor, dto);
  }

  @Get('team')
  @RequirePlatformPermission(...SELF)
  team(@StaffUser() actor: HrActor, @Query() q: DayQueryDto) {
    return this.svc.teamDay(actor, q.date);
  }

  @Patch('team/reports/:id')
  @ApiOperation({ summary: 'Review a report of someone who reports to me' })
  @RequirePlatformPermission(...SELF)
  review(@StaffUser() actor: HrActor, @Param('id', ParseIntPipe) id: number, @Body() dto: ReviewDto) {
    return this.svc.review(actor, id, dto);
  }

  @Get('tasks')
  @RequirePlatformPermission(...SELF)
  mine(@StaffUser() actor: HrActor) {
    return this.svc.tasks(actor, 'mine');
  }

  @Get('tasks/given')
  @RequirePlatformPermission(...SELF)
  given(@StaffUser() actor: HrActor) {
    return this.svc.tasks(actor, 'given');
  }

  @Post('tasks')
  @RequirePlatformPermission(...SELF)
  assign(@StaffUser() actor: HrActor, @Body() dto: CreateTaskDto) {
    return this.svc.assign(actor, dto);
  }

  @Patch('tasks/:id')
  @RequirePlatformPermission(...SELF)
  status(@StaffUser() actor: HrActor, @Param('id', ParseIntPipe) id: number, @Body() dto: TaskStatusDto) {
    return this.svc.setTaskStatus(actor, id, dto);
  }
}

@ApiTags('Staff / Daily reports')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(StaffJwtGuard, StaffInstituteAdminViewOnlyGuard, StaffPermissionsGuard))
@Controller('api/staff/daily-reports')
export class DailyReportsController {
  constructor(private readonly svc: DailyWorkService) {}

  @Get()
  @RequirePlatformPermission('erp.hr.member.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'staff_members', action: 'read' })
  list(@StaffUser() actor: HrActor, @Query() q: DayQueryDto) {
    return this.svc.allReports(actor, q.date);
  }
}
