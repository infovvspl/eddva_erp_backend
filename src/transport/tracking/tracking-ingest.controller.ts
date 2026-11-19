import {
  Body,
  Controller,
  HttpException,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { TrackingService } from './tracking.service';
import { IngestLocationDto } from './dto/ingest-location.dto';
import { TrackingIngestAuthService } from './ingest-auth/tracking-ingest-auth.service';
import {
  clientAddress,
  IngestRateLimiter,
} from './ingest-auth/ingest-rate-limiter';
import { ingestRatePerMinute } from './ingest-auth/ingest-auth.config';

/**
 * GPS ingestion, called by the GPS units (not by logged-in staff), so it does not use the JWT/permission guards of
 * TrackingController. Each device sends its own key (`X-Device-Key`), issued per device by an admin
 * (POST api/transport/tracking/gps-devices/:deviceId/ingest-key) or the CLI (npm run gps-device-key).
 * Order on every ping: rate limit → key check (TRACKING_INGEST_AUTH: off | log | enforce, default log) → store.
 */
@ApiTags('Transport / Tracking (GPS units)')
@Controller('api/transport/tracking')
export class TrackingIngestController {
  constructor(
    private readonly trackingService: TrackingService,
    private readonly ingestAuth: TrackingIngestAuthService,
    private readonly limiter: IngestRateLimiter,
  ) {}

  @Post('ingest/:vehicleId')
  @ApiOperation({ summary: 'Ingest a GPS location ping from a vehicle device' })
  @ApiHeader({
    name: 'X-Device-Key',
    required: false,
    description:
      'The device key (gpsd_<device_id>_...). Required when TRACKING_INGEST_AUTH=enforce.',
  })
  @ApiResponse({
    status: 201,
    description: 'Location ping recorded successfully.',
  })
  @ApiResponse({
    status: 401,
    description:
      'Device key missing or invalid (TRACKING_INGEST_AUTH=enforce).',
  })
  @ApiResponse({
    status: 429,
    description:
      'Too many pings for this vehicle from this address in one minute.',
  })
  async ingestLocation(
    @Param('vehicleId', ParseIntPipe) vehicleId: number,
    @Body() dto: IngestLocationDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const from = clientAddress(
      req.socket.remoteAddress,
      req.headers['x-forwarded-for'],
      req.headers['x-real-ip'],
    );
    const wait = this.limiter.hit(
      `${vehicleId}|${from}`,
      ingestRatePerMinute(),
    );
    if (wait > 0) {
      res.setHeader('Retry-After', String(wait));
      throw new HttpException(
        'Too many location pings for this vehicle; slow down',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    await this.ingestAuth.check(vehicleId, req.headers, from);
    return this.trackingService.ingestLocationPing(vehicleId, dto);
  }
}
