import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';
import { TransportAuditService } from '../common/transport-audit.service';
import { TRANSPORT_ENTITY } from '../common/transport-entities';
import { TrActor, trBranchOf, trScopeOf } from '../common/tr-actor';
import { CreateVehicleDto } from './dto/create-vehicle.dto';
import { UpdateVehicleDto } from './dto/update-vehicle.dto';

/**
 * Branch-wise: a vehicle belongs to one branch (NULL = the whole institute, as every vehicle from before). The optional `actor` is the
 * platform user; without it (the module login) nothing is filtered and what is created has no branch, exactly as before.
 */
@Injectable()
export class VehiclesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: TransportAuditService,
    private readonly branchGate: BranchWriteGate,
  ) {}

  async create(instituteId: string, dto: CreateVehicleDto, actorId?: string, actor?: TrActor) {
    const existing = await this.prisma.transportVehicle.findUnique({
      where: { institute_id_registration_number: { institute_id: instituteId, registration_number: dto.registration_number } },
    });
    if (existing) throw new ConflictException(`Vehicle "${dto.registration_number}" already exists`);

    const branch_id = trBranchOf(actor);
    if (branch_id) await this.branchGate.assertWritable(branch_id);

    const vehicle = await this.prisma.transportVehicle.create({
      data: { institute_id: instituteId, branch_id, registration_number: dto.registration_number, capacity: dto.capacity ?? 40, model: dto.model, is_active: dto.is_active ?? true },
    });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.VEHICLE, entityId: String(vehicle.vehicle_id), action: 'create' });
    return vehicle;
  }

  async findAll(instituteId: string, search?: string, actor?: TrActor) {
    return this.prisma.transportVehicle.findMany({
      where: {
        AND: [{ institute_id: instituteId, registration_number: search ? { contains: search, mode: 'insensitive' } : undefined }, trScopeOf(actor, 'TransportVehicle')],
      },
      orderBy: { registration_number: 'asc' },
    });
  }

  async findOne(instituteId: string, id: number, actor?: TrActor) {
    const vehicle = await this.prisma.transportVehicle.findFirst({ where: { AND: [{ vehicle_id: id, institute_id: instituteId }, trScopeOf(actor, 'TransportVehicle')] } });
    if (!vehicle) throw new NotFoundException(`Vehicle #${id} not found`);
    return vehicle;
  }

  /** For a change: the vehicle inside the caller's branches, and its branch must be open (a closed branch is read-only). */
  private async findForWrite(instituteId: string, id: number, actor?: TrActor) {
    const vehicle = await this.findOne(instituteId, id, actor);
    if (vehicle.branch_id) await this.branchGate.assertWritable(vehicle.branch_id);
    return vehicle;
  }

  async update(instituteId: string, id: number, dto: UpdateVehicleDto, actorId?: string, actor?: TrActor) {
    const existing = await this.findForWrite(instituteId, id, actor);

    if (dto.registration_number && dto.registration_number !== existing.registration_number) {
      const clash = await this.prisma.transportVehicle.findUnique({
        where: { institute_id_registration_number: { institute_id: instituteId, registration_number: dto.registration_number } },
      });
      if (clash) throw new ConflictException(`Vehicle "${dto.registration_number}" already exists`);
    }

    const updated = await this.prisma.transportVehicle.update({
      where: { vehicle_id: id },
      data: dto,
    });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.VEHICLE, entityId: String(id), action: 'update' });
    return updated;
  }

  async remove(instituteId: string, id: number, actorId?: string, actor?: TrActor) {
    await this.findForWrite(instituteId, id, actor);
    try {
      await this.prisma.transportVehicle.delete({ where: { vehicle_id: id } });
    } catch (err: any) {
      if (err?.code === 'P2003') {
        throw new ConflictException(`Vehicle #${id} has route assignments, GPS/location history, or maintenance records and cannot be deleted — set is_active=false instead`);
      }
      throw err;
    }
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.VEHICLE, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }
}
