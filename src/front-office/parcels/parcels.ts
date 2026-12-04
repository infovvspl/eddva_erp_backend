import { Body, Controller, Get, Injectable, NotFoundException, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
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
/** Where a parcel can go from each state. */
const NEXT: Record<string, Record<string, string[]>> = {
  incoming: { received: ['handed_over', 'returned'], handed_over: [], returned: [] },
  outgoing: { to_send: ['dispatched'], dispatched: ['delivered', 'returned'], delivered: [], returned: [] },
};
const FIRST: Record<string, string> = { incoming: 'received', outgoing: 'to_send' };

export class CreateParcelDto {
  @IsIn(DIRECTIONS) direction: 'incoming' | 'outgoing';
  @IsString() @IsNotEmpty() @MaxLength(120) courier_name: string;
  @IsOptional() @IsString() @MaxLength(120) tracking_number?: string;
  @IsString() @IsNotEmpty() @MaxLength(160) sender_name: string;
  @IsString() @IsNotEmpty() @MaxLength(160) recipient_name: string;
  @IsOptional() @IsString() @MaxLength(30) recipient_phone?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}

export class ParcelStatusDto {
  @IsIn(['handed_over', 'returned', 'dispatched', 'delivered']) status: string;
  /** Who collected it (needed when handing over). */
  @IsOptional() @IsString() @MaxLength(160) handed_to?: string;
}

export class QueryParcelsDto {
  @IsOptional() @IsIn(DIRECTIONS) direction?: string;
  @IsOptional() @IsString() @MaxLength(20) status?: string;
  /** Matches tracking number, sender, recipient or courier. */
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date_from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) date_to?: string;
}

/** The parcel and courier register of the front desk. A parcel belongs to one branch (NULL = the whole institute). */
@Injectable()
export class ParcelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: FrontOfficeAuditService,
    private readonly branchGate: BranchWriteGate,
  ) {}

  async create(instituteId: string, dto: CreateParcelDto, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const branch_id = foBranchOf(actor);
    if (branch_id) await this.branchGate.assertWritable(branch_id);
    const parcel = await this.prisma.frontOfficeParcel.create({
      data: { ...dto, institute_id, branch_id, status: FIRST[dto.direction], created_by: actor?.eddva_user_id },
    });
    await this.audit.log({ userId: actor?.eddva_user_id, entityType: 'parcel', entityId: String(parcel.parcel_id), action: 'create' });
    return parcel;
  }

  list(instituteId: string, q: QueryParcelsDto, actor?: FoActor) {
    const like = q.q?.trim() ? { contains: q.q.trim(), mode: 'insensitive' as const } : null;
    const where: Prisma.FrontOfficeParcelWhereInput = {
      AND: [
        { institute_id: requireInstituteId(instituteId) },
        foScopeOf(actor, 'FrontOfficeParcel'),
        like ? { OR: [{ tracking_number: like }, { sender_name: like }, { recipient_name: like }, { courier_name: like }] } : {},
      ],
      ...(q.direction ? { direction: q.direction } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.date_from || q.date_to
        ? { created_at: { ...(q.date_from ? { gte: new Date(`${q.date_from}T00:00:00.000Z`) } : {}), ...(q.date_to ? { lte: new Date(`${q.date_to}T23:59:59.999Z`) } : {}) } }
        : {}),
    };
    return this.prisma.frontOfficeParcel.findMany({ where, orderBy: { created_at: 'desc' }, take: 500 });
  }

  async setStatus(instituteId: string, id: number, dto: ParcelStatusDto, actor?: FoActor) {
    const institute_id = requireInstituteId(instituteId);
    const parcel = await this.prisma.frontOfficeParcel.findFirst({ where: { AND: [{ parcel_id: id, institute_id }, foScopeOf(actor, 'FrontOfficeParcel')] } });
    if (!parcel) throw new NotFoundException(`Parcel #${id} not found`);
    if (parcel.branch_id) await this.branchGate.assertWritable(parcel.branch_id);
    if (!NEXT[parcel.direction]?.[parcel.status]?.includes(dto.status)) {
      throw new NotFoundException(`A ${parcel.direction} parcel that is "${parcel.status}" cannot become "${dto.status}"`);
    }
    const handedTo = dto.handed_to?.trim() || null;
    if (dto.status === 'handed_over' && !handedTo) throw new NotFoundException('Say who collected the parcel');
    const updated = await this.prisma.frontOfficeParcel.update({
      where: { parcel_id: id },
      data: { status: dto.status, handed_to: handedTo, handled_at: new Date() },
    });
    await this.audit.log({ userId: actor?.eddva_user_id, entityType: 'parcel', entityId: String(id), action: `status:${dto.status}` });
    return updated;
  }
}

// The contracts have no parcel permission: the front desk's visitor permissions are used.
@ApiTags('Front Office / Parcels')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(FrontOfficeJwtGuard, FrontOfficeInstituteAdminViewOnlyGuard, FrontOfficePermissionsGuard))
@Controller('api/front-office/parcels')
export class ParcelsController {
  constructor(private readonly svc: ParcelsService) {}

  @Post()
  @RequirePlatformPermission('erp.front_office.visitor.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'visitors', action: 'create' })
  @ApiOperation({ summary: 'Record a parcel or courier item, coming in or going out' })
  create(@Body() dto: CreateParcelDto, @FrontOfficeUser() user: FoActor) {
    return this.svc.create(user.institute_id, dto, user);
  }

  @Get()
  @RequirePlatformPermission('erp.front_office.visitor.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'visitors', action: 'read' })
  list(@Query() q: QueryParcelsDto, @FrontOfficeUser() user: FoActor) {
    return this.svc.list(user.institute_id, q, user);
  }

  @Patch(':id/status')
  @RequirePlatformPermission('erp.front_office.visitor.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'visitors', action: 'update' })
  setStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: ParcelStatusDto, @FrontOfficeUser() user: FoActor) {
    return this.svc.setStatus(user.institute_id, id, dto, user);
  }
}
