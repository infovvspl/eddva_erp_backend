import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';
import { TransportAuditService } from '../common/transport-audit.service';
import { TRANSPORT_ENTITY } from '../common/transport-entities';
import { TrActor, assertSameBranch, trBranchOf, trScopeOf } from '../common/tr-actor';
import { CreateRouteDto } from './dto/create-route.dto';
import { UpdateRouteDto } from './dto/update-route.dto';
import { CreateRouteStopDto } from './dto/create-route-stop.dto';
import { AssignVehicleToRouteDto } from './dto/assign-vehicle.dto';

/**
 * Branch-wise: a route belongs to one branch (NULL = the whole institute, as before). Its stops and vehicle assignments follow the route.
 * The optional `actor` is the platform user; without it (the module login) nothing is filtered, exactly as before.
 */
@Injectable()
export class RoutesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: TransportAuditService,
    private readonly branchGate: BranchWriteGate,
  ) {}

  async create(instituteId: string, dto: CreateRouteDto, actorId?: string, actor?: TrActor) {
    const branch_id = trBranchOf(actor);
    if (branch_id) await this.branchGate.assertWritable(branch_id);
    const { branch_id: _named, ...fields } = dto; // the branch named in the request was resolved by the guard; the record gets the resolved one
    const route = await this.prisma.transportRoute.create({ data: { ...fields, institute_id: instituteId, branch_id } });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.ROUTE, entityId: String(route.route_id), action: 'create' });
    return route;
  }

  async findAll(instituteId: string, search?: string, actor?: TrActor) {
    return this.prisma.transportRoute.findMany({
      where: { AND: [{ institute_id: instituteId, name: search ? { contains: search, mode: 'insensitive' } : undefined }, trScopeOf(actor, 'TransportRoute')] },
      orderBy: { name: 'asc' },
    });
  }

  async findOne(instituteId: string, id: number, actor?: TrActor) {
    const route = await this.prisma.transportRoute.findFirst({
      where: { AND: [{ route_id: id, institute_id: instituteId }, trScopeOf(actor, 'TransportRoute')] },
      include: { stops: { orderBy: { sequence_no: 'asc' } } },
    });
    if (!route) throw new NotFoundException(`Route #${id} not found`);
    return route;
  }

  /** The route inside the caller's branches (another branch's is a 404); `write` also requires its branch to be open. */
  private async assertExists(instituteId: string, id: number, actor?: TrActor, write = false) {
    const route = await this.prisma.transportRoute.findFirst({ where: { AND: [{ route_id: id, institute_id: instituteId }, trScopeOf(actor, 'TransportRoute')] } });
    if (!route) throw new NotFoundException(`Route #${id} not found`);
    if (write && route.branch_id) await this.branchGate.assertWritable(route.branch_id);
    return route;
  }

  async update(instituteId: string, id: number, dto: UpdateRouteDto, actorId?: string, actor?: TrActor) {
    await this.assertExists(instituteId, id, actor, true);
    const updated = await this.prisma.transportRoute.update({ where: { route_id: id }, data: dto });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.ROUTE, entityId: String(id), action: 'update' });
    return updated;
  }

  async remove(instituteId: string, id: number, actorId?: string, actor?: TrActor) {
    await this.assertExists(instituteId, id, actor, true);
    await this.prisma.transportRoute.delete({ where: { route_id: id } });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.ROUTE, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }

  // ─── Stops ────────────────────────────────────────────────────────────

  async addStop(instituteId: string, routeId: number, dto: CreateRouteStopDto, actorId?: string, actor?: TrActor) {
    await this.assertExists(instituteId, routeId, actor, true);
    const stop = await this.prisma.transportRouteStop.create({ data: { ...dto, route_id: routeId } });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.ROUTE_STOP, entityId: String(stop.stop_id), action: 'create', metadata: { route_id: routeId } });
    return stop;
  }

  async getStops(instituteId: string, routeId: number, actor?: TrActor) {
    await this.assertExists(instituteId, routeId, actor);
    return this.prisma.transportRouteStop.findMany({ where: { route_id: routeId }, orderBy: { sequence_no: 'asc' } });
  }

  // ─── Vehicle Assignments ──────────────────────────────────────────────

  async assignVehicle(instituteId: string, routeId: number, vehicleId: number, dto: AssignVehicleToRouteDto, actorId?: string, actor?: TrActor) {
    const route = await this.assertExists(instituteId, routeId, actor, true);

    const vehicle = await this.prisma.transportVehicle.findFirst({ where: { AND: [{ vehicle_id: vehicleId, institute_id: instituteId }, trScopeOf(actor, 'TransportVehicle')] } });
    if (!vehicle) throw new NotFoundException(`Vehicle #${vehicleId} not found`);
    assertSameBranch(actor, route, vehicle);

    if (dto.driver_id) {
      const driver = await this.prisma.transportDriver.findFirst({ where: { AND: [{ driver_id: dto.driver_id, institute_id: instituteId }, trScopeOf(actor, 'TransportDriver')] } });
      if (!driver) throw new NotFoundException(`Driver #${dto.driver_id} not found`);
      assertSameBranch(actor, route, driver);
    }

    const assignment = await this.prisma.transportRouteVehicleAssignment.create({
      data: {
        route_id: routeId,
        vehicle_id: vehicleId,
        driver_id: dto.driver_id,
        effective_from: new Date(dto.effective_from),
      },
    });
    await this.audit.log({
      userId: actorId,
      entityType: TRANSPORT_ENTITY.ROUTE_VEHICLE_ASSIGNMENT,
      entityId: String(assignment.assignment_id),
      action: 'create',
      metadata: { route_id: routeId, vehicle_id: vehicleId, driver_id: dto.driver_id },
    });
    return assignment;
  }

  async getVehicleAssignments(instituteId: string, routeId: number, actor?: TrActor) {
    await this.assertExists(instituteId, routeId, actor);
    return this.prisma.transportRouteVehicleAssignment.findMany({
      where: { route_id: routeId },
      include: { vehicle: true, driver: true },
      orderBy: { effective_from: 'desc' },
    });
  }
}
