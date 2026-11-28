import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { AttendancePersonType, AttendancePunchDirection, AttendanceSyncLog, AttendanceSyncStatus, Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { AttendanceEngineService } from '../common/attendance-engine.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';
import { AttendanceSettingsService } from '../setup/settings.service';

export const hashDeviceKey = (key: string) => createHash('sha256').update(key).digest('hex');
const newDeviceKey = () => `attd_${randomBytes(24).toString('base64url')}`;

/** Punches stamped further ahead than this are held back (device clock is wrong). */
const FUTURE_TOLERANCE_MS = 10 * 60000;
/** A punch that reaches the server this long after it happened came from a device that was offline. */
const DELAYED_AFTER_MS = 10 * 60000;
/** Anything older than this is rejected as implausible (a reset device clock, not a real punch). */
const MAX_PUNCH_AGE_MS = 366 * 24 * 60 * 60000;
export const MAX_BATCH = 500;
const MAX_ERRORS_KEPT = 50;

export class CreateDeviceDto {
  @ApiProperty({ example: 'Main Gate Reader' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiProperty({ example: 'ZK-AB12345678', description: "The device's serial number (unique)" })
  @IsString()
  @MinLength(3)
  @MaxLength(80)
  serial_number: string;

  @ApiPropertyOptional({ example: 'Front gate' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @IsInt()
  branch_id?: number;
}

export class UpdateDeviceDto extends PartialType(CreateDeviceDto) {
  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;
}

/**
 * Deliberately lenient: the batch is validated item by item in the service so that one bad
 * punch is reported (and logged) instead of failing — or silently hiding — the whole upload.
 */
export class IngestPunchesDto {
  @ApiPropertyOptional({
    example: 'GATE1-2026-11-23-0007',
    description: 'Your own id for this batch. Re-sending the same id returns the original result instead of re-processing it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  batch_id?: string;

  @ApiProperty({
    description: `Up to ${MAX_BATCH} punches: { biometric_id, punched_at (ISO-8601 with offset), direction? }`,
    example: [{ biometric_id: '101', punched_at: '2026-11-23T09:05:00+05:30' }],
  })
  @IsOptional()
  punches?: unknown;
}

export class QueryPunchesDto {
  @ApiPropertyOptional({ description: 'true = only processed, false = only unmatched/unprocessed' })
  @IsOptional()
  processed?: string;
  @ApiPropertyOptional({ description: 'true = only punches that arrived late (device was offline)' })
  @IsOptional()
  delayed?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() device_id?: number;
  @ApiPropertyOptional({ example: '2026-11-23' }) @IsOptional() @IsDateString() date?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() page?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() limit?: number;
}

export class QuerySyncLogsDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() device_id?: number;
  @ApiPropertyOptional({ enum: AttendanceSyncStatus }) @IsOptional() @IsEnum(AttendanceSyncStatus) status?: AttendanceSyncStatus;
  @ApiPropertyOptional({ example: '2026-11-01' }) @IsOptional() @IsDateString() from?: string;
  @ApiPropertyOptional({ example: '2026-11-30' }) @IsOptional() @IsDateString() to?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() page?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() limit?: number;
}

export class MappingItemDto {
  @ApiProperty({ example: 'ADM-2026-0101', description: 'Admission number (students) or employee code (employees)' })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  key: string;

  @ApiProperty({ example: '1042', description: 'Enrollment id on the biometric device' })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  biometric_id: string;
}

export class BulkMappingDto {
  @ApiProperty({ enum: ['student', 'employee'] })
  @IsIn(['student', 'employee'])
  person_type: AttendancePersonType;

  @ApiProperty({ type: [MappingItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => MappingItemDto)
  mappings: MappingItemDto[];
}

type PunchRow = Prisma.AttendanceBiometricPunchGetPayload<object>;
export type Connectivity = 'online' | 'offline' | 'never' | 'disabled';

export interface SyncError {
  index: number;
  biometric_id?: string;
  reason: string;
}

export function connectivityOf(
  device: { is_active: boolean; last_seen_at: Date | null },
  offlineAfterMinutes: number,
  now = new Date(),
): { connectivity: Connectivity; minutes_since_seen: number | null } {
  if (!device.last_seen_at) return { connectivity: device.is_active ? 'never' : 'disabled', minutes_since_seen: null };
  const minutes = Math.floor((now.getTime() - device.last_seen_at.getTime()) / 60000);
  if (!device.is_active) return { connectivity: 'disabled', minutes_since_seen: minutes };
  return { connectivity: minutes <= offlineAfterMinutes ? 'online' : 'offline', minutes_since_seen: minutes };
}

@Injectable()
export class BiometricService {
  private readonly logger = new Logger(BiometricService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: AttendanceEngineService,
    private readonly audit: AttendanceAuditService,
    private readonly settings: AttendanceSettingsService,
    private readonly scope: AttendanceScopeService,
  ) {}

  // ── Device admin ───────────────────────────────────────────────────────────

  /** Devices with live connectivity, backlog and last-sync information. */
  async listDevices(who: AttActor | string) {
    const instituteId = typeof who === 'string' ? who : who.institute_id;
    const r = typeof who === 'string' ? undefined : await this.scope.reachOf(who);
    const [settings, devices] = await Promise.all([
      this.settings.get(instituteId),
      this.prisma.attendanceBiometricDevice.findMany({
        where: { AND: [{ institute_id: instituteId }, r ? this.scope.device(r) : {}] },
        select: {
          device_id: true, institute_id: true, branch_id: true, name: true, serial_number: true, location: true,
          is_active: true, last_seen_at: true, created_at: true,
          branch: { select: { name: true } },
          _count: { select: { punches: true } },
        },
        orderBy: { name: 'asc' },
      }),
    ]);
    const ids = devices.map((d) => d.device_id);
    const since = new Date(Date.now() - 24 * 60 * 60000);
    const [pending, failed, lastSyncs] = await Promise.all([
      this.prisma.attendanceBiometricPunch.groupBy({
        by: ['device_id'],
        where: { device_id: { in: ids }, processed: false },
        _count: { _all: true },
        _min: { punched_at: true },
      }),
      this.prisma.attendanceSyncLog.groupBy({
        by: ['device_id'],
        where: { device_id: { in: ids }, status: { in: ['failed', 'partial'] }, received_at: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.attendanceSyncLog.findMany({
        where: { device_id: { in: ids } },
        distinct: ['device_id'],
        orderBy: [{ device_id: 'asc' }, { received_at: 'desc' }],
        select: { device_id: true, sync_id: true, received_at: true, status: true, total_count: true, accepted_count: true, rejected_count: true, delayed_count: true },
      }),
    ]);
    const pendingBy = new Map(pending.map((p) => [p.device_id, p]));
    const failedBy = new Map(failed.map((f) => [f.device_id, f._count._all]));
    const lastBy = new Map(lastSyncs.map((l) => [l.device_id, l]));
    const now = new Date();

    return devices.map((d) => ({
      ...d,
      ...connectivityOf(d, settings.device_offline_after_minutes, now),
      pending_punches: pendingBy.get(d.device_id)?._count._all ?? 0,
      oldest_pending_at: pendingBy.get(d.device_id)?._min.punched_at ?? null,
      failed_syncs_24h: failedBy.get(d.device_id) ?? 0,
      last_sync: lastBy.get(d.device_id) ?? null,
    }));
  }

  /** Administrator's overview: totals across devices plus the per-device rows. */
  async syncStatus(actor: AttActor) {
    const [settings, devices] = await Promise.all([this.settings.get(actor.institute_id), this.listDevices(actor)]);
    const totals = {
      devices: devices.length,
      online: devices.filter((d) => d.connectivity === 'online').length,
      offline: devices.filter((d) => d.connectivity === 'offline').length,
      never_connected: devices.filter((d) => d.connectivity === 'never').length,
      disabled: devices.filter((d) => d.connectivity === 'disabled').length,
      pending_punches: devices.reduce((n, d) => n + d.pending_punches, 0),
      failed_syncs_24h: devices.reduce((n, d) => n + d.failed_syncs_24h, 0),
    };
    return { offline_after_minutes: settings.device_offline_after_minutes, totals, devices };
  }

  private async assertBranch(instituteId: string, branchId?: number) {
    if (!branchId) return;
    const b = await this.prisma.attendanceBranch.findFirst({ where: { branch_id: branchId, institute_id: instituteId } });
    if (!b) throw new NotFoundException(`Branch #${branchId} not found`);
  }

  /** Creates a device and returns its API key — the only time the raw key is ever shown. */
  async createDevice(actor: AttActor, dto: CreateDeviceDto) {
    await this.assertBranch(actor.institute_id, dto.branch_id);
    await this.assertDeviceBranchForCreate(actor, dto.branch_id);
    const key = newDeviceKey();
    try {
      const d = await this.prisma.attendanceBiometricDevice.create({
        data: { institute_id: actor.institute_id, ...dto, key_hash: hashDeviceKey(key) },
      });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.DEVICE, entityId: String(d.device_id), action: 'create' });
      return { device_id: d.device_id, name: d.name, serial_number: d.serial_number, api_key: key, note: 'Store this key now — it cannot be shown again' };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(`A device with serial number "${dto.serial_number}" already exists`);
      }
      throw e;
    }
  }

  /**
   * On a platform sign-in a device belongs to a branch the person reaches. A device with no branch is the whole institute's, so
   * only a whole-institute grant may make one.
   */
  private async assertDeviceBranchForCreate(actor: AttActor, branchId?: number): Promise<void> {
    const r = await this.scope.reachOf(actor);
    if (r.unrestricted && branchId == null) return;
    if (branchId == null) {
      throw new UnprocessableEntityException({ message: 'Say which branch this device is for (branch_id).', error: 'BRANCH_REQUIRED' });
    }
    await this.scope.branchForCreate(actor, branchId);
  }

  /** A device by id. On a platform sign-in a device of a branch the person does not reach is not found. */
  private async getDevice(actor: AttActor, id: number) {
    const r = await this.scope.reachOf(actor);
    const d = await this.prisma.attendanceBiometricDevice.findFirst({
      where: { AND: [{ device_id: id, institute_id: actor.institute_id }, this.scope.device(r)] },
    });
    if (!d) throw new NotFoundException(`Device #${id} not found`);
    return d;
  }

  async updateDevice(actor: AttActor, id: number, dto: UpdateDeviceDto) {
    const existing = await this.getDevice(actor, id);
    await this.scope.assertWritable(actor, existing.branch_id);
    if (actor.platform && dto.branch_id !== undefined && dto.branch_id !== existing.branch_id) {
      throw new UnprocessableEntityException({ message: 'A device cannot be moved to another branch.', error: 'BRANCH_CHANGE_NOT_ALLOWED' });
    }
    await this.assertBranch(actor.institute_id, dto.branch_id);
    try {
      const d = await this.prisma.attendanceBiometricDevice.update({
        where: { device_id: id },
        data: dto,
        select: { device_id: true, name: true, serial_number: true, location: true, is_active: true, branch_id: true },
      });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.DEVICE, entityId: String(id), action: 'update' });
      return d;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(`A device with serial number "${dto.serial_number}" already exists`);
      }
      throw e;
    }
  }

  async rotateKey(actor: AttActor, id: number) {
    const existing = await this.getDevice(actor, id);
    await this.scope.assertWritable(actor, existing.branch_id);
    const key = newDeviceKey();
    await this.prisma.attendanceBiometricDevice.update({ where: { device_id: id }, data: { key_hash: hashDeviceKey(key) } });
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.DEVICE, entityId: String(id), action: 'rotate_key' });
    return { device_id: id, api_key: key, note: 'The previous key no longer works. Store this key now — it cannot be shown again' };
  }

  /** A device that has logged punches is deactivated instead of deleted, to keep the punch log intact. */
  async removeDevice(actor: AttActor, id: number) {
    const existing = await this.getDevice(actor, id);
    await this.scope.assertWritable(actor, existing.branch_id);
    const [punches, syncs] = await Promise.all([
      this.prisma.attendanceBiometricPunch.count({ where: { device_id: id } }),
      this.prisma.attendanceSyncLog.count({ where: { device_id: id } }),
    ]);
    if (punches + syncs > 0) {
      await this.prisma.attendanceBiometricDevice.update({ where: { device_id: id }, data: { is_active: false } });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.DEVICE, entityId: String(id), action: 'deactivate' });
      return { deleted: false, deactivated: true, reason: 'Device has a punch / sync history' };
    }
    await this.prisma.attendanceBiometricDevice.delete({ where: { device_id: id } });
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.DEVICE, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }

  async listPunches(actor: AttActor, q: QueryPunchesDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const r = await this.scope.reachOf(actor);
    const where: Prisma.AttendanceBiometricPunchWhereInput = {
      institute_id: actor.institute_id,
      device: this.scope.device(r),
      ...(q.processed === 'true' ? { processed: true } : q.processed === 'false' ? { processed: false } : {}),
      ...(q.delayed === 'true' ? { is_delayed: true } : {}),
      ...(q.device_id ? { device_id: q.device_id } : {}),
      ...(q.date
        ? { punched_at: { gte: new Date(`${q.date.slice(0, 10)}T00:00:00.000Z`), lt: new Date(Date.parse(`${q.date.slice(0, 10)}T00:00:00.000Z`) + 86400000) } }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.attendanceBiometricPunch.findMany({
        where,
        include: {
          device: { select: { name: true } },
          student: { select: { name: true, admission_no: true } },
          employee: { select: { name: true, employee_code: true } },
        },
        orderBy: { punched_at: 'desc' },
        skip,
        take,
      }),
      this.prisma.attendanceBiometricPunch.count({ where }),
    ]);
    return { data: rows, pagination: buildMeta(total, page, limit) };
  }

  async listSyncLogs(actor: AttActor, q: QuerySyncLogsDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const r = await this.scope.reachOf(actor);
    const where: Prisma.AttendanceSyncLogWhereInput = {
      institute_id: actor.institute_id,
      device: this.scope.device(r),
      ...(q.device_id ? { device_id: q.device_id } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.from || q.to
        ? {
            received_at: {
              ...(q.from ? { gte: new Date(`${q.from.slice(0, 10)}T00:00:00.000Z`) } : {}),
              ...(q.to ? { lt: new Date(Date.parse(`${q.to.slice(0, 10)}T00:00:00.000Z`) + 86400000) } : {}),
            },
          }
        : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.attendanceSyncLog.findMany({
        where,
        include: { device: { select: { name: true, serial_number: true } } },
        orderBy: { received_at: 'desc' },
        skip,
        take,
      }),
      this.prisma.attendanceSyncLog.count({ where }),
    ]);
    return { data: rows, pagination: buildMeta(total, page, limit) };
  }

  // ── Device → server ────────────────────────────────────────────────────────

  /** Lightweight "I'm alive" ping so connectivity is known even when nobody has punched. */
  async heartbeat(device: { device_id: number; institute_id: string }) {
    await this.prisma.attendanceBiometricDevice.update({ where: { device_id: device.device_id }, data: { last_seen_at: new Date() } });
    const s = await this.settings.get(device.institute_id);
    return { status: 'ok', server_time: new Date().toISOString(), timezone: s.timezone };
  }

  private summary(log: AttendanceSyncLog, extra: Record<string, unknown> = {}) {
    return {
      sync_id: log.sync_id,
      batch_id: log.batch_id,
      status: log.status,
      received: log.total_count,
      accepted: log.accepted_count,
      duplicates: log.duplicate_count,
      matched: log.matched_count,
      unmatched: log.unmatched_count,
      rejected: log.rejected_count,
      delayed: log.delayed_count,
      errors: (log.errors as unknown as SyncError[] | null) ?? [],
      error_summary: log.error_summary,
      ...extra,
    };
  }

  /**
   * Accepts a batch from a device that already authenticated via its API key.
   *
   * Built for devices that buffer punches while offline and upload them later:
   *  - every batch — including failed ones — leaves a sync log row;
   *  - a punch already stored (same device / id / time) is counted as a duplicate, so a
   *    device that re-sends everything after a dropped connection is harmless;
   *  - an optional `batch_id` makes the whole upload idempotent (the original result is replayed);
   *  - bad items are rejected individually with a reason, the rest of the batch still goes through;
   *  - punches that arrive long after they happened are flagged as delayed.
   */
  async ingest(device: { device_id: number; institute_id: string }, body: IngestPunchesDto) {
    const receivedAt = new Date();
    await this.prisma.attendanceBiometricDevice.update({ where: { device_id: device.device_id }, data: { last_seen_at: receivedAt } });

    const batchId = typeof body.batch_id === 'string' && body.batch_id.trim() ? body.batch_id.trim().slice(0, 80) : null;
    let log: AttendanceSyncLog;
    try {
      log = await this.prisma.attendanceSyncLog.create({
        data: { institute_id: device.institute_id, device_id: device.device_id, batch_id: batchId, received_at: receivedAt, status: 'failed', error_summary: 'Batch did not finish processing' },
      });
    } catch (e) {
      if (batchId && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const previous = await this.prisma.attendanceSyncLog.findUnique({ where: { device_id_batch_id: { device_id: device.device_id, batch_id: batchId } } });
        if (previous) return this.summary(previous, { replayed: true });
      }
      throw e;
    }

    const raw = body.punches;
    try {
      if (!Array.isArray(raw)) throw new BadRequestException('"punches" must be an array');
      if (raw.length > MAX_BATCH) {
        throw new BadRequestException(`A batch can hold at most ${MAX_BATCH} punches (got ${raw.length}) — split it into smaller batches`);
      }

      const errors: SyncError[] = [];
      let rejected = 0;
      const reject = (index: number, reason: string, biometric_id?: string) => {
        rejected++;
        if (errors.length < MAX_ERRORS_KEPT) errors.push({ index, reason, ...(biometric_id ? { biometric_id } : {}) });
      };

      let duplicates = 0;
      let delayed = 0;
      const stored: PunchRow[] = [];
      let oldest: Date | null = null;
      let newest: Date | null = null;

      for (let i = 0; i < raw.length; i++) {
        const item = raw[i] as Record<string, unknown> | null;
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          reject(i, 'Not an object');
          continue;
        }
        const idRaw = item.biometric_id;
        const biometricId = typeof idRaw === 'string' || typeof idRaw === 'number' ? String(idRaw).trim() : '';
        if (!biometricId || biometricId.length > 40) {
          reject(i, 'biometric_id is missing or longer than 40 characters');
          continue;
        }
        const tsRaw = item.punched_at;
        const punchedAt = typeof tsRaw === 'string' || typeof tsRaw === 'number' ? new Date(tsRaw) : null;
        if (!punchedAt || Number.isNaN(punchedAt.getTime())) {
          reject(i, 'punched_at is missing or not a valid date-time', biometricId);
          continue;
        }
        if (receivedAt.getTime() - punchedAt.getTime() > MAX_PUNCH_AGE_MS) {
          reject(i, 'punched_at is more than a year old — check the device clock', biometricId);
          continue;
        }
        const dir = item.direction;
        const direction: AttendancePunchDirection = dir === 'in' || dir === 'out' ? dir : 'auto';
        const isDelayed = receivedAt.getTime() - punchedAt.getTime() > DELAYED_AFTER_MS;

        try {
          stored.push(
            await this.prisma.attendanceBiometricPunch.create({
              data: {
                institute_id: device.institute_id,
                device_id: device.device_id,
                biometric_id: biometricId,
                punched_at: punchedAt,
                direction,
                sync_id: log.sync_id,
                is_delayed: isDelayed,
              },
            }),
          );
          if (isDelayed) delayed++;
        } catch (e) {
          if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') duplicates++;
          else throw e;
        }
        if (!oldest || punchedAt < oldest) oldest = punchedAt;
        if (!newest || punchedAt > newest) newest = punchedAt;
      }

      const outcome = await this.processPunches(stored);
      const status: AttendanceSyncStatus = rejected > 0 || outcome.errored > 0 ? (stored.length + duplicates === 0 ? 'failed' : 'partial') : 'success';
      const problems: string[] = [];
      if (rejected > 0) problems.push(`${rejected} punch(es) rejected${errors[0] ? ` — e.g. ${errors[0].reason}` : ''}`);
      if (outcome.errored > 0) problems.push(`${outcome.errored} punch(es) hit a processing error and will be retried`);

      const finished = await this.prisma.attendanceSyncLog.update({
        where: { sync_id: log.sync_id },
        data: {
          total_count: raw.length,
          accepted_count: stored.length,
          duplicate_count: duplicates,
          matched_count: outcome.processed,
          unmatched_count: outcome.unmatched,
          rejected_count: rejected,
          delayed_count: delayed,
          oldest_punch_at: oldest,
          newest_punch_at: newest,
          status,
          error_summary: problems.length ? problems.join('; ') : null,
          errors: errors.length ? (errors as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
        },
      });
      return this.summary(finished);
    } catch (err) {
      await this.prisma.attendanceSyncLog
        .update({
          where: { sync_id: log.sync_id },
          data: {
            status: 'failed',
            total_count: Array.isArray(raw) ? raw.length : 0,
            error_summary: (err instanceof Error ? err.message : String(err)).slice(0, 500),
          },
        })
        .catch((e) => this.logger.error('Could not record the failed sync', e as Error));
      throw err;
    }
  }

  /**
   * Resolves each punch to a student or employee by biometric id and feeds it to
   * the engine in time order (so a device's out-of-order upload still yields the
   * right first/last punch). Unmatched punches stay for reprocessing once the
   * roster is fixed.
   */
  async processPunches(punches: PunchRow[]) {
    const sorted = [...punches].sort((a, b) => a.punched_at.getTime() - b.punched_at.getTime());
    let processed = 0;
    let unmatched = 0;
    let errored = 0;
    for (const p of sorted) {
      try {
        const note = await this.processOne(p);
        if (note.matched) processed++;
        else unmatched++;
      } catch (err) {
        errored++;
        this.logger.error(`Failed processing punch #${p.punch_id}`, err as Error);
        await this.prisma.attendanceBiometricPunch.update({
          where: { punch_id: p.punch_id },
          data: { process_note: 'Processing error — will retry' },
        });
      }
    }
    return { processed, unmatched, errored };
  }

  private async processOne(p: PunchRow): Promise<{ matched: boolean }> {
    if (p.punched_at.getTime() > Date.now() + FUTURE_TOLERANCE_MS) {
      await this.prisma.attendanceBiometricPunch.update({ where: { punch_id: p.punch_id }, data: { process_note: 'Timestamp is in the future — check the device clock' } });
      return { matched: false };
    }
    const [student, employee] = await Promise.all([
      this.prisma.attendanceStudent.findFirst({ where: { institute_id: p.institute_id, biometric_id: p.biometric_id, status: 'active' } }),
      this.prisma.attendanceEmployee.findFirst({ where: { institute_id: p.institute_id, biometric_id: p.biometric_id, status: 'active' } }),
    ]);
    if (student && employee) {
      await this.prisma.attendanceBiometricPunch.update({
        where: { punch_id: p.punch_id },
        data: { process_note: 'Ambiguous: this biometric id belongs to both a student and an employee' },
      });
      return { matched: false };
    }
    if (!student && !employee) {
      await this.prisma.attendanceBiometricPunch.update({ where: { punch_id: p.punch_id }, data: { process_note: 'No active student or employee has this biometric id' } });
      return { matched: false };
    }

    if (student) {
      const r = await this.engine.studentPunch(p.institute_id, student, p.punched_at, 'biometric');
      await this.prisma.attendanceBiometricPunch.update({
        where: { punch_id: p.punch_id },
        data: { person_type: 'student', student_id: student.student_id, processed: true, process_note: r.action },
      });
    } else if (employee) {
      const r = await this.engine.staffPunch(p.institute_id, employee, p.punched_at, 'biometric');
      await this.prisma.attendanceBiometricPunch.update({
        where: { punch_id: p.punch_id },
        data: { person_type: 'employee', employee_id: employee.employee_id, processed: true, process_note: r.action },
      });
    }
    return { matched: true };
  }

  /** Retries unprocessed punches (e.g. after a roster fix). Scoped to one institute, or all when omitted (scheduler). */
  async reprocess(instituteId?: string, limit = 1000, actor?: AttActor) {
    const r = actor ? await this.scope.reachOf(actor) : undefined;
    const rows = await this.prisma.attendanceBiometricPunch.findMany({
      where: { processed: false, ...(instituteId ? { institute_id: instituteId } : {}), ...(r ? { device: this.scope.device(r) } : {}) },
      orderBy: { punched_at: 'asc' },
      take: limit,
    });
    return this.processPunches(rows);
  }

  // ── Student / employee ↔ biometric id mapping ──────────────────────────────

  /**
   * Maps many people to their device enrollment ids at once (by admission number /
   * employee code), then retries any punches that were waiting for those ids.
   */
  async bulkMap(actor: AttActor, dto: BulkMappingDto) {
    const isStudent = dto.person_type === 'student';
    const reach = await this.scope.reachOf(actor);
    const mapped: number[] = [];
    const skipped: Array<{ key: string; reason: string }> = [];
    const seenIds = new Set<string>();

    for (const m of dto.mappings) {
      const id = m.biometric_id.trim();
      if (seenIds.has(id)) {
        skipped.push({ key: m.key, reason: `Biometric id "${id}" appears more than once in this list` });
        continue;
      }
      seenIds.add(id);
      try {
        if (isStudent) {
          const s = await this.prisma.attendanceStudent.findFirst({
            where: { AND: [{ institute_id: actor.institute_id, admission_no: m.key.trim() }, this.scope.student(reach)] },
            select: { student_id: true, section: { select: { class: { select: { branch_id: true } } } } },
          });
          if (!s) { skipped.push({ key: m.key, reason: 'No student with this admission number' }); continue; }
          await this.scope.assertWritable(actor, s.section.class.branch_id);
          await this.prisma.attendanceStudent.update({ where: { student_id: s.student_id }, data: { biometric_id: id } });
          mapped.push(s.student_id);
        } else {
          const e = await this.prisma.attendanceEmployee.findFirst({
            where: { AND: [{ institute_id: actor.institute_id, employee_code: m.key.trim() }, this.scope.employee(reach)] },
            select: { employee_id: true, branch_id: true },
          });
          if (!e) { skipped.push({ key: m.key, reason: 'No employee with this code' }); continue; }
          await this.scope.assertWritable(actor, e.branch_id);
          await this.prisma.attendanceEmployee.update({ where: { employee_id: e.employee_id }, data: { biometric_id: id } });
          mapped.push(e.employee_id);
        }
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          skipped.push({ key: m.key, reason: `Biometric id "${id}" is already assigned to someone else` });
        } else {
          throw err;
        }
      }
    }
    await this.audit.log(actor, {
      entityType: isStudent ? ATTENDANCE_ENTITY.STUDENT : ATTENDANCE_ENTITY.EMPLOYEE,
      entityId: 'bulk',
      action: 'map_biometric_ids',
      metadata: { mapped: mapped.length, skipped: skipped.length },
    });
    const retry = mapped.length > 0 ? await this.reprocess(actor.institute_id) : { processed: 0, unmatched: 0, errored: 0 };
    return { mapped_count: mapped.length, skipped_count: skipped.length, skipped, waiting_punches_matched: retry.processed };
  }
}
