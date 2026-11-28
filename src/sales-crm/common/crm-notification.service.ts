import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface CrmNotificationEvent {
  instituteId: string;
  entityType: string;
  entityId: number;
  eventType: string;
  message: string;
}

/** Recipient used for notices addressed to the institute's administrators. */
export const ADMIN_RECIPIENT = 'admin';

/**
 * DB-logged notification outbox — same "log only" convention as every other module: no SMS /
 * e-mail provider exists in this codebase, so rows stay `queued`; the web and mobile apps read
 * them as an in-app inbox (`recipient` = the salesperson's id, or `admin`). A notification
 * failure must never roll back the business operation that triggered it.
 */
@Injectable()
export class CrmNotificationService {
  private readonly logger = new Logger(CrmNotificationService.name);

  constructor(private readonly prisma: PrismaService) {}

  async notify(
    event: CrmNotificationEvent,
    recipient?: string | null,
  ): Promise<void> {
    const row: Prisma.CrmNotificationCreateManyInput = {
      institute_id: event.instituteId,
      entity_type: event.entityType,
      entity_id: event.entityId,
      event_type: event.eventType,
      message: event.message,
      recipient: recipient ?? null,
    };
    try {
      await this.prisma.crmNotification.create({ data: row });
    } catch (err) {
      this.logger.error('Failed to record CRM notification', err as Error);
    }
  }

  async list(
    instituteId: string,
    query: {
      event_type?: string;
      entity_type?: string;
      /** Only notices for these recipients; undefined = everyone (administrators). */
      recipients?: string[];
      unread?: boolean;
      skip: number;
      take: number;
    },
  ) {
    const where: Prisma.CrmNotificationWhereInput = {
      institute_id: instituteId,
      ...(query.event_type ? { event_type: query.event_type } : {}),
      ...(query.entity_type ? { entity_type: query.entity_type } : {}),
      ...(query.recipients ? { recipient: { in: query.recipients } } : {}),
      ...(query.unread ? { read_at: null } : {}),
    };
    const [rows, total, unread] = await this.prisma.$transaction([
      this.prisma.crmNotification.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: query.skip,
        take: query.take,
      }),
      this.prisma.crmNotification.count({ where }),
      this.prisma.crmNotification.count({ where: { ...where, read_at: null } }),
    ]);
    return { rows, total, unread };
  }

  async markRead(
    instituteId: string,
    recipients: string[] | undefined,
    ids?: number[],
  ): Promise<number> {
    const r = await this.prisma.crmNotification.updateMany({
      where: {
        institute_id: instituteId,
        read_at: null,
        ...(recipients ? { recipient: { in: recipients } } : {}),
        ...(ids ? { notification_id: { in: ids } } : {}),
      },
      data: { read_at: new Date() },
    });
    return r.count;
  }

  unreadCount(instituteId: string, recipients: string[]): Promise<number> {
    return this.prisma.crmNotification.count({
      where: {
        institute_id: instituteId,
        recipient: { in: recipients },
        read_at: null,
      },
    });
  }
}
