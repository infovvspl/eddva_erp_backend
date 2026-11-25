import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';
import { TransportAuditService } from '../common/transport-audit.service';
import { TRANSPORT_ENTITY } from '../common/transport-entities';
import { TrActor, assertSameBranch, trBranchOf, trScopeOf } from '../common/tr-actor';
import { CreatePassengerDto } from './dto/create-passenger.dto';
import { UpdatePassengerDto } from './dto/update-passenger.dto';
import { AllocatePassengerRouteDto } from './dto/allocate-route.dto';

/**
 * Branch-wise: a passenger belongs to one branch (NULL = the whole institute, as before). Their route allocations follow the passenger and
 * must be on a route of the same branch. The optional `actor` is the platform user; without it (the module login) nothing is filtered.
 */
@Injectable()
export class PassengersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: TransportAuditService,
    private readonly branchGate: BranchWriteGate,
  ) {}

  async create(instituteId: string, dto: CreatePassengerDto, actorId?: string, actor?: TrActor) {
    const branch_id = trBranchOf(actor);
    if (branch_id) await this.branchGate.assertWritable(branch_id);
    const { branch_id: _named, ...fields } = dto; // the branch named in the request was resolved by the guard; the record gets the resolved one
    const passenger = await this.prisma.transportPassenger.create({ data: { ...fields, institute_id: instituteId, branch_id } });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.PASSENGER, entityId: String(passenger.passenger_id), action: 'create' });
    return passenger;
  }

  async findAll(instituteId: string, search?: string, type?: string, actor?: TrActor) {
    return this.prisma.transportPassenger.findMany({
      where: {
        AND: [{ institute_id: instituteId, type: type as any, name: search ? { contains: search, mode: 'insensitive' } : undefined }, trScopeOf(actor, 'TransportPassenger')],
      },
      orderBy: { name: 'asc' },
    });
  }

  async findOne(instituteId: string, id: number, actor?: TrActor) {
    const passenger = await this.prisma.transportPassenger.findFirst({ where: { AND: [{ passenger_id: id, institute_id: instituteId }, trScopeOf(actor, 'TransportPassenger')] } });
    if (!passenger) throw new NotFoundException(`Passenger #${id} not found`);
    return passenger;
  }

  /** For a change: the passenger inside the caller's branches, and its branch must be open. */
  private async findForWrite(instituteId: string, id: number, actor?: TrActor) {
    const passenger = await this.findOne(instituteId, id, actor);
    if (passenger.branch_id) await this.branchGate.assertWritable(passenger.branch_id);
    return passenger;
  }

  async update(instituteId: string, id: number, dto: UpdatePassengerDto, actorId?: string, actor?: TrActor) {
    await this.findForWrite(instituteId, id, actor);
    const updated = await this.prisma.transportPassenger.update({ where: { passenger_id: id }, data: dto as any });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.PASSENGER, entityId: String(id), action: 'update' });
    return updated;
  }

  // ─── Route Allocations ────────────────────────────────────────────────

  async allocateRoute(instituteId: string, passengerId: number, routeId: number, dto: AllocatePassengerRouteDto, actorId?: string, actor?: TrActor) {
    const passenger = await this.findForWrite(instituteId, passengerId, actor);

    const route = await this.prisma.transportRoute.findFirst({ where: { AND: [{ route_id: routeId, institute_id: instituteId }, trScopeOf(actor, 'TransportRoute')] } });
    if (!route) throw new NotFoundException(`Route #${routeId} not found`);
    assertSameBranch(actor, passenger, route);

    if (dto.pickup_stop_id) {
      const stop = await this.prisma.transportRouteStop.findFirst({ where: { stop_id: dto.pickup_stop_id, route_id: routeId } });
      if (!stop) throw new NotFoundException(`Pickup stop #${dto.pickup_stop_id} not found on route #${routeId}`);
    }
    if (dto.drop_stop_id) {
      const stop = await this.prisma.transportRouteStop.findFirst({ where: { stop_id: dto.drop_stop_id, route_id: routeId } });
      if (!stop) throw new NotFoundException(`Drop stop #${dto.drop_stop_id} not found on route #${routeId}`);
    }

    const allocation = await this.prisma.transportPassengerRouteAllocation.create({
      data: {
        passenger_id: passengerId,
        route_id: routeId,
        pickup_stop_id: dto.pickup_stop_id,
        drop_stop_id: dto.drop_stop_id,
        effective_from: new Date(dto.effective_from),
      },
    });
    await this.audit.log({
      userId: actorId,
      entityType: TRANSPORT_ENTITY.PASSENGER_ALLOCATION,
      entityId: String(allocation.allocation_id),
      action: 'create',
      metadata: { passenger_id: passengerId, route_id: routeId },
    });
    return allocation;
  }

  async getAllocations(instituteId: string, passengerId: number, actor?: TrActor) {
    await this.findOne(instituteId, passengerId, actor);
    return this.prisma.transportPassengerRouteAllocation.findMany({
      where: { passenger_id: passengerId },
      include: { route: true, pickup_stop: true, drop_stop: true },
      orderBy: { effective_from: 'desc' },
    });
  }
}
