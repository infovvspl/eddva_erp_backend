import { BadRequestException, Body, Controller, Get, Injectable, NotFoundException, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { requireInstituteId } from '../../common/utils/require-institute.util';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import { PrismaService } from '../../prisma/prisma.service';
import { FrontOfficeInstituteAdminViewOnlyGuard } from '../auth/front-office-institute-admin-view-only.guard';
import { FrontOfficeJwtGuard } from '../auth/front-office-jwt.guard';
import { FrontOfficePermissionsGuard } from '../auth/front-office-permissions.guard';
import { FrontOfficeUser } from '../auth/front-office-user.decorator';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { FrontOfficeAuditService } from '../common/front-office-audit.service';
import { foBranchOf, foScopeOf } from '../common/fo-actor';
import type { FoActor } from '../common/fo-actor';

const DIRECTIONS = ['incoming', 'outgoing'] as const;
const STATUSES = ['attempted', 'connected', 'missed', 'follow_up_needed'] as const;
const PHONE = /^[+0-9][0-9 ()-]{5,28}$/;

export class CreateCallDto {
  @IsIn(DIRECTIONS) direction: 'incoming' | 'outgoing';
  @IsIn(STATUSES) status: (typeof STATUSES)[number];
  @IsString() @IsNotEmpty() @MaxLength(160) contact_name: string;
  @Matches(PHONE, { message: 'contact_phone must be a phone number' }) contact_phone: string;
  @IsOptional() @IsString() @MaxLength(160) purpose?: string;
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  /** When the call happened; now when left out. */
  @IsOptional() @IsDateString() call_at?: string;
  @IsOptional() @IsInt() @Min(0) @Max(36000) duration_seconds?: number;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) follow_up_on?: string;
}

/** Only the outcome may be changed afterwards: who, when and which number stay as first logged. */
export class UpdateCallDto {
  @IsOptional() @IsIn(STATUSES) status?: (typeof STATUSES)[number];
  @IsOptional() @IsString() @MaxLength(1000) notes?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) follow_up_on?: string;
}

export class QueryCallsDto {
  @IsOptional() @IsIn(DIRECTIONS) direction?: string;
  @IsOptional() @IsIn(STATUSES) status?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date_from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date_to?: string;
  /** Contact name or number, or who logged it. */
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
/** An India calendar day as instants. */
const from = (d: string) => new Date(`${d}T00:00:00.000+05:30`);
const to = (d: string) => new Date(`${d}T23:59:59.999+05:30`);

/**
 * The front desk's and telecallers' call log: direction, outcome and follow-up. There is no delete, and the number, time and
 * author cannot be edited, so a senior sees what was logged and when. It records what people enter: it does not prove that a
 * telephone call took place.
 */
@Injectable()
export class CallLogsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FrontOfficeAuditService,
    private readonly branchGate: BranchWriteGate,
  ) {}

  async create(instituteId: string, dto: CreateCallDto, actor?: FoActor, now = new Date()) {
    const institute_id = requireInstituteId(instituteId);
    const call_at = dto.call_at ? new Date(dto.call_at) : now;
    if (call_at.getTime() > now.getTime() + 5 * 60_000) throw new BadRequestException('A call cannot be logged in the future');
    const branch_id = foBranchOf(actor);
    if (branch_id) await this.branchGate.assertWritable(branch_id);
    const call = await this.prisma.frontOfficeCallLog.create({
      data: {
        institute_id, branch_id, direction: dto.direction, status: dto.status, contact_name: dto.contact_name.trim(),
        contact_phone: dto.contact_phone.trim(), purpose: dto.purpose, notes: dto.notes, call_at, duration_seconds: dto.duration_seconds,
        follow_up_on: dto.follow_up_on ? day(dto.follow_up_on) : null, created_by: actor?.eddva_user_id,
        logged_by_name: await this.nameOf(institute_id, actor),
      },
    });
    await this.audit.log({ userId: actor?.eddva_user_id, entityType: 'call_log', entityId: String(call.call_id), action: 'create' });
    return call;
  }

  /** A platform sign-in is known by a reference, not a name: take the name from the person's Staff record when there is one. */
  private async nameOf(institute_id: string, actor?: FoActor): Promise<string | null> {
    if (!actor) return null;
    const ref = actor.eddva_user_id;
    const staff = ref
      ? await this.prisma.staffMember.findFirst({ where: { institute_id, lms_user_id: { in: [ref, ref.slice(ref.indexOf(':') + 1)] } }, select: { full_name: true } })
      : null;
    return staff?.full_name ?? (actor as { user_name?: string }).user_name ?? ref ?? null;
  }

  private where(institute_id: string, q: QueryCallsDto, actor?: FoActor): Prisma.FrontOfficeCallLogWhereInput {
    const like = q.q?.trim() ? { contains: q.q.trim(), mode: 'insensitive' as const } : null;
    return {
      AND: [
        { institute_id },
        foScopeOf(actor, 'FrontOfficeCallLog'),
        like ? { OR: [{ contact_name: like }, { contact_phone: like }, { logged_by_name: like }] } : {},
      ],
      ...(q.direction ? { direction: q.direction } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.date_from || q.date_to ? { call_at: { ...(q.date_from ? { gte: from(q.date_from) } : {}), ...(q.date_to ? { lte: to(q.date_to) } : {}) } } : {}),
    };
  }

  list(instituteId: string, q: QueryCallsDto, actor?: FoActor) {
    return this.prisma.frontOfficeCallLog.findMany({ where: this.where(requireInstituteId(instituteId), q, actor), orderBy: { call_at: 'desc' }, take: 500 });
  }

  /** Per person: how many calls, by direction and outcome. What a senior looks at. */
  async summary(instituteId: string, q: QueryCallsDto, actor?: FoActor) {
    const rows = await this.prisma.frontOfficeCallLog.groupBy({
      by: ['logged_by_name', 'direction', 'status'],
      where: this.where(requireInstituteId(instituteId), q, actor),
      _count: { _all: true },
    });
    const people = new Map<string, { name: string; total: number; incoming: number; outgoing: number; attempted: number; connected: number; missed: number; follow_up_needed: number }>();
    for (const r of rows) {
      const name = r.logged_by_name ?? 'Unknown';
      const p = people.get(name) ?? { name, total: 0, incoming: 0, outgoing: 0, attempted: 0, connected: 0, missed: 0, follow_up_needed: 0 };
      p.total += r._count._all;
      p[r.direction as 'incoming' | 'outgoing'] += r._count._all;
      p[r.status as 'attempted' | 'connected' | 'missed' | 'follow_up_needed'] += r._count._all;
      people.set(name, p);
    }
    return [...people.values()].sort((a, b) => b.total - a.total);
  }

  async update(instituteId: string, id: number, dto: UpdateCallDto, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const call = await this.prisma.frontOfficeCallLog.findFirst({ where: { AND: [{ call_id: id, institute_id }, foScopeOf(actor, 'FrontOfficeCallLog')] } });
    if (!call) throw new NotFoundException(`Call #${id} not found`);
    if (call.branch_id) await this.branchGate.assertWritable(call.branch_id);
    const updated = await this.prisma.frontOfficeCallLog.update({
      where: { call_id: id },
      data: { status: dto.status, notes: dto.notes, follow_up_on: dto.follow_up_on ? day(dto.follow_up_on) : undefined },
    });
    await this.audit.log({ userId: actor?.eddva_user_id, entityType: 'call_log', entityId: String(id), action: 'update', metadata: { from: call.status, to: updated.status } });
    return updated;
  }
}

// The contracts have no call permission: the enquiry permissions are used (calls are enquiry handling).
@ApiTags('Front Office / Call log')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(FrontOfficeJwtGuard, FrontOfficeInstituteAdminViewOnlyGuard, FrontOfficePermissionsGuard))
@Controller('api/front-office/calls')
export class CallLogsController {
  constructor(private readonly svc: CallLogsService) {}

  @Post()
  @RequirePlatformPermission('erp.front_office.enquiry.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'create' })
  create(@Body() dto: CreateCallDto, @FrontOfficeUser() user: FoActor) {
    return this.svc.create(user.institute_id, dto, user);
  }

  @Get()
  @RequirePlatformPermission('erp.front_office.enquiry.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'read' })
  list(@Query() q: QueryCallsDto, @FrontOfficeUser() user: FoActor) {
    return this.svc.list(user.institute_id, q, user);
  }

  @Get('summary')
  @ApiOperation({ summary: 'Calls per person, by direction and outcome' })
  @RequirePlatformPermission('erp.front_office.enquiry.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'read' })
  summary(@Query() q: QueryCallsDto, @FrontOfficeUser() user: FoActor) {
    return this.svc.summary(user.institute_id, q, user);
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.front_office.enquiry.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'update' })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateCallDto, @FrontOfficeUser() user: FoActor) {
    return this.svc.update(user.institute_id, id, dto, user);
  }
}
