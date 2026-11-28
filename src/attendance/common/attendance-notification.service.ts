import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface AttendanceNotificationEvent {
  instituteId: string;
  entityType: string;
  entityId: number;
  eventType: string;
  message: string;
}

/**
 * DB-logged notification outbox — same "log only" convention as every other
 * module: no SMS/email provider exists in this codebase, so rows stay `queued`.
 * A notification failure must never roll back the business operation that
 * triggered it, so errors are swallowed and logged here.
 */
@Injectable()
export class AttendanceNotificationService {
  private readonly logger = new Logger(AttendanceNotificationService.name);

  constructor(private readonly prisma: PrismaService) {}

  async notify(event: AttendanceNotificationEvent, recipient?: string | null): Promise<void> {
    const row: Prisma.AttendanceNotificationCreateManyInput = {
      institute_id: event.instituteId,
      entity_type: event.entityType,
      entity_id: event.entityId,
      event_type: event.eventType,
      message: event.message,
      recipient: recipient ?? null,
    };
    try {
      await this.prisma.attendanceNotification.create({ data: row });
    } catch (err) {
      this.logger.error('Failed to record attendance notification', err as Error);
    }
  }

  async list(
    instituteId: string,
    query: { event_type?: string; entity_type?: string; skip: number; take: number },
  ) {
    const where: Prisma.AttendanceNotificationWhereInput = {
      institute_id: instituteId,
      ...(query.event_type ? { event_type: query.event_type } : {}),
      ...(query.entity_type ? { entity_type: query.entity_type } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.attendanceNotification.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.attendanceNotification.count({ where }),
    ]);
    return { rows, total };
  }
}
