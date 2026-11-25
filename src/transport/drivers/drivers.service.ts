import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { BranchWriteGate } from '../../platform-auth/branch-write-gate';
import { TransportAuditService } from '../common/transport-audit.service';
import { TRANSPORT_ENTITY } from '../common/transport-entities';
import { TrActor, assertSameBranch, trBranchOf, trScopeOf } from '../common/tr-actor';
import { CreateDriverDto } from './dto/create-driver.dto';
import { UpdateDriverDto } from './dto/update-driver.dto';
import { CreateDriverDocumentDto } from './dto/create-driver-document.dto';
import { AssignVehicleToDriverDto } from './dto/assign-vehicle-to-driver.dto';

/**
 * `status` is never auto-flipped when a license expires — only an explicit
 * update() call changes it. A driver whose license has lapsed should still
 * read 'license_expired' rather than the stale 'active' it was created or
 * last saved with; on_leave/inactive are left alone since a human already
 * chose a more specific status for those.
 */
function withEffectiveStatus<T extends { status: string; license_expiry: Date }>(driver: T): T {
  if (driver.status === 'active' && driver.license_expiry < new Date()) {
    return { ...driver, status: 'license_expired' };
  }
  return driver;
}

/**
 * Branch-wise: a driver belongs to one branch (NULL = the whole institute, as before). Documents and vehicle history follow the driver.
 * The optional `actor` is the platform user; without it (the module login) nothing is filtered, exactly as before.
 */
@Injectable()
export class DriversService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: TransportAuditService,
    private readonly branchGate: BranchWriteGate,
  ) {}

  async create(instituteId: string, dto: CreateDriverDto, actorId?: string, actor?: TrActor) {
    const branch_id = trBranchOf(actor);
    if (branch_id) await this.branchGate.assertWritable(branch_id);
    const driver = await this.prisma.transportDriver.create({
      data: {
        institute_id: instituteId,
        branch_id,
        name: dto.name,
        phone: dto.phone,
        license_number: dto.license_number,
        license_expiry: new Date(dto.license_expiry),
        address: dto.address,
        photo_url: dto.photo_url,
        joining_date: dto.joining_date ? new Date(dto.joining_date) : undefined,
      },
    });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.DRIVER, entityId: String(driver.driver_id), action: 'create' });
    return driver;
  }

  async findAll(instituteId: string, search?: string, actor?: TrActor) {
    const drivers = await this.prisma.transportDriver.findMany({
      where: {
        AND: [
          {
            institute_id: instituteId,
            OR: search ? [{ name: { contains: search, mode: 'insensitive' } }, { license_number: { contains: search, mode: 'insensitive' } }] : undefined,
          },
          trScopeOf(actor, 'TransportDriver'),
        ],
      },
      orderBy: { name: 'asc' },
    });
    return drivers.map(withEffectiveStatus);
  }

  async findOne(instituteId: string, id: number, actor?: TrActor) {
    const driver = await this.prisma.transportDriver.findFirst({ where: { AND: [{ driver_id: id, institute_id: instituteId }, trScopeOf(actor, 'TransportDriver')] } });
    if (!driver) throw new NotFoundException(`Driver #${id} not found`);
    return withEffectiveStatus(driver);
  }

  /** For a change: the driver inside the caller's branches, and its branch must be open. */
  private async findForWrite(instituteId: string, id: number, actor?: TrActor) {
    const driver = await this.findOne(instituteId, id, actor);
    if (driver.branch_id) await this.branchGate.assertWritable(driver.branch_id);
    return driver;
  }

  async update(instituteId: string, id: number, dto: UpdateDriverDto, actorId?: string, actor?: TrActor) {
    await this.findForWrite(instituteId, id, actor);
    const updated = await this.prisma.transportDriver.update({
      where: { driver_id: id },
      data: {
        name: dto.name,
        phone: dto.phone,
        license_number: dto.license_number,
        license_expiry: dto.license_expiry ? new Date(dto.license_expiry) : undefined,
        address: dto.address,
        photo_url: dto.photo_url,
        joining_date: dto.joining_date ? new Date(dto.joining_date) : undefined,
        status: dto.status as any,
      },
    });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.DRIVER, entityId: String(id), action: 'update' });
    return updated;
  }

  // ─── Documents ────────────────────────────────────────────────────────

  async addDocument(instituteId: string, driverId: number, dto: CreateDriverDocumentDto, actorId?: string, actor?: TrActor) {
    await this.findForWrite(instituteId, driverId, actor);
    const doc = await this.prisma.transportDriverDocument.create({
      data: { driver_id: driverId, doc_type: dto.doc_type, doc_url: dto.doc_url, expiry_date: dto.expiry_date ? new Date(dto.expiry_date) : undefined },
    });
    await this.audit.log({ userId: actorId, entityType: TRANSPORT_ENTITY.DRIVER_DOCUMENT, entityId: String(doc.document_id), action: 'create', metadata: { driver_id: driverId } });
    return doc;
  }

  async getDocuments(instituteId: string, driverId: number, actor?: TrActor) {
    await this.findOne(instituteId, driverId, actor);
    return this.prisma.transportDriverDocument.findMany({ where: { driver_id: driverId }, orderBy: { created_at: 'desc' } });
  }

  // ─── Vehicle History ──────────────────────────────────────────────────

  async assignVehicle(instituteId: string, driverId: number, vehicleId: number, dto: AssignVehicleToDriverDto, actorId?: string, actor?: TrActor) {
    const driver = await this.findForWrite(instituteId, driverId, actor);
    const vehicle = await this.prisma.transportVehicle.findFirst({ where: { AND: [{ vehicle_id: vehicleId, institute_id: instituteId }, trScopeOf(actor, 'TransportVehicle')] } });
    if (!vehicle) throw new NotFoundException(`Vehicle #${vehicleId} not found`);
    assertSameBranch(actor, driver, vehicle);

    const history = await this.prisma.transportDriverVehicleHistory.create({
      data: { driver_id: driverId, vehicle_id: vehicleId, assigned_from: new Date(dto.assigned_from) },
    });
    await this.audit.log({
      userId: actorId,
      entityType: TRANSPORT_ENTITY.DRIVER_VEHICLE_HISTORY,
      entityId: String(history.history_id),
      action: 'create',
      metadata: { driver_id: driverId, vehicle_id: vehicleId },
    });
    return history;
  }

  async getVehicleHistory(instituteId: string, driverId: number, actor?: TrActor) {
    await this.findOne(instituteId, driverId, actor);
    return this.prisma.transportDriverVehicleHistory.findMany({
      where: { driver_id: driverId },
      include: { vehicle: true },
      orderBy: { assigned_from: 'desc' },
    });
  }
}
