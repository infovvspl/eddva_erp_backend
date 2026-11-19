import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { deviceIdOfKey, keyMatchesHash, presentedKey } from './device-secret';
import { ingestAuthMode } from './ingest-auth.config';

export type IngestKeyCheck =
  | { valid: true; deviceId: number }
  | { valid: false; reason: 'missing' | 'invalid' | 'wrong_vehicle' };

/**
 * Decides whether a GPS ping may be stored, by TRACKING_INGEST_AUTH (see ingest-auth.config.ts). The same 401 answer is given
 * for every failure in enforce mode, and it is given before the vehicle is looked up, so the endpoint no longer tells anyone
 * which vehicle ids exist. A presented key is never logged.
 */
@Injectable()
export class TrackingIngestAuthService {
  private readonly logger = new Logger('TrackingIngestAuth');

  constructor(private readonly prisma: PrismaService) {}

  async check(
    vehicleId: number,
    headers: Record<string, string | string[] | undefined>,
    clientAddress: string,
  ): Promise<void> {
    const mode = ingestAuthMode();
    if (mode === 'off') return;
    const result = await this.verify(vehicleId, presentedKey(headers));
    if (result.valid) return;
    if (mode === 'enforce')
      throw new UnauthorizedException('Device key missing or invalid');
    this.logger.warn(
      `GPS ping for vehicle ${vehicleId} accepted without a valid device key (${result.reason}) from ${clientAddress}; it will be refused once TRACKING_INGEST_AUTH=enforce`,
    );
  }

  async verify(
    vehicleId: number,
    key: string | undefined,
  ): Promise<IngestKeyCheck> {
    if (!key) return { valid: false, reason: 'missing' };
    const deviceId = deviceIdOfKey(key);
    if (deviceId === null) return { valid: false, reason: 'invalid' };
    const device = await this.prisma.transportGpsDevice.findUnique({
      where: { device_id: deviceId },
      select: { vehicle_id: true, ingest_secret_hash: true },
    });
    if (!device || !keyMatchesHash(key, device.ingest_secret_hash))
      return { valid: false, reason: 'invalid' };
    if (device.vehicle_id !== vehicleId)
      return { valid: false, reason: 'wrong_vehicle' };
    return { valid: true, deviceId };
  }
}
