import { NotFoundException } from '@nestjs/common';
import type { PrismaClient, TransportGpsDevice } from '@prisma/client';
import { TRANSPORT_ENTITY } from '../../common/transport-entities';
import { hashDeviceKey, newDeviceKey } from './device-secret';

type AuditLike = {
  log(params: {
    userId?: string;
    entityType: string;
    entityId: string;
    action: string;
    metadata?: unknown;
  }): Promise<unknown>;
};

/** A device as the API shows it: everything except the key hash, plus whether a key exists. */
export function toPublicDevice(d: TransportGpsDevice) {
  const { ingest_secret_hash, ...rest } = d;
  return { ...rest, has_ingest_secret: ingest_secret_hash !== null };
}

/**
 * Issues (or rotates) a device's ingest key. Shared by the admin endpoint and the CLI, so both check the institute and both
 * write the same audit row. Returns the key once; only its hash is stored.
 */
export async function issueDeviceKey(
  prisma: Pick<PrismaClient, 'transportGpsDevice'>,
  audit: AuditLike,
  instituteId: string,
  deviceId: number,
  actorId: string | undefined,
  via: 'api' | 'cli',
) {
  const device = await prisma.transportGpsDevice.findFirst({
    where: { device_id: deviceId, vehicle: { institute_id: instituteId } },
    select: { device_id: true, vehicle_id: true, ingest_secret_hash: true },
  });
  if (!device) throw new NotFoundException(`GPS device #${deviceId} not found`);

  const secret = newDeviceKey(device.device_id);
  const issuedAt = new Date();
  await prisma.transportGpsDevice.update({
    where: { device_id: device.device_id },
    data: {
      ingest_secret_hash: hashDeviceKey(secret),
      ingest_secret_issued_at: issuedAt,
    },
  });
  await audit.log({
    userId: actorId,
    entityType: TRANSPORT_ENTITY.GPS_DEVICE,
    entityId: String(device.device_id),
    action: device.ingest_secret_hash
      ? 'rotate_ingest_key'
      : 'issue_ingest_key',
    metadata: { vehicle_id: device.vehicle_id, via },
  });
  return {
    device_id: device.device_id,
    vehicle_id: device.vehicle_id,
    secret,
    issued_at: issuedAt,
    how_to_use:
      'Send it on every ping as the header "X-Device-Key: <secret>" (or "Authorization: Device <secret>"). It is shown only now.',
  };
}
