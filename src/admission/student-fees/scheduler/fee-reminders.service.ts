import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { ADM_ENTITY } from '../../common/admission-entities';
import { AdmissionNotificationService } from '../../notifications/admission-notification.service';
import { FeeSettingsService } from '../config/fee-settings.service';
import { addDays, feeToday, isoDate } from '../common/fee-dates.util';
import { daysBetween } from '../common/fee-math.util';
import { feeRecipients } from '../common/fee-recipients.util';
import { chargeBalanceCte, num } from '../common/fee-balance.sql';

interface DueRow {
  charge_id: number;
  confirmation_id: number;
  label: string;
  due_date: Date;
  due: unknown;
  student_name: string;
  enrollment_number: string;
  guardian_contact: string | null;
  email: string | null;
  phone: string;
}

/**
 * Due-date reminders. Each (charge, reminder) is logged once, so running the
 * job twice — or on two servers — never sends the same reminder twice.
 *   • N days before the due date (Settings → reminder days)
 *   • on the due date
 *   • the day after, then every M days while unpaid (Settings → overdue every)
 * Delivery follows the rest of the module: a row in the notification outbox.
 */
@Injectable()
export class FeeRemindersService {
  private readonly logger = new Logger(FeeRemindersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: FeeSettingsService,
    private readonly notifications: AdmissionNotificationService,
  ) {}

  async run(asOf: Date = feeToday()): Promise<{ institutes: number; reminders: number; students: number }> {
    const institutes = await this.prisma.studentFeeCharge.findMany({
      where: { status: 'open' },
      select: { institute_id: true },
      distinct: ['institute_id'],
    });
    let reminders = 0;
    let students = 0;
    for (const { institute_id } of institutes) {
      try {
        const r = await this.runForInstitute(institute_id, asOf);
        reminders += r.reminders;
        students += r.students;
      } catch (err) {
        this.logger.error(`Fee reminders failed for institute ${institute_id}`, err as Error);
      }
    }
    return { institutes: institutes.length, reminders, students };
  }

  async runForInstitute(instituteId: string, asOf: Date): Promise<{ reminders: number; students: number }> {
    const settings = await this.settings.get(instituteId);
    const before = [...new Set(settings.reminder_days_before)].filter((d) => d > 0);
    const every = settings.overdue_reminder_every;

    // Only charges whose due date can possibly trigger something today.
    const horizon = addDays(asOf, Math.max(0, ...before));
    const rows = await this.prisma.$queryRaw<DueRow[]>(Prisma.sql`
      WITH ${chargeBalanceCte(instituteId)}
      SELECT cb.charge_id, cb.confirmation_id, cb.label, cb.due_date, cb.due,
             ap.name AS student_name, conf.enrollment_number, ap.guardian_contact, ap.email, ap.phone
      FROM cb
      JOIN admission_confirmations conf ON conf.confirmation_id = cb.confirmation_id AND conf.status = 'confirmed'
      JOIN admission_applications app ON app.application_id = conf.application_id
      JOIN admission_applicants ap ON ap.applicant_id = app.applicant_id
      WHERE cb.due > 0 AND cb.due_date <= ${horizon}::date`);

    const fresh: Array<{ row: DueRow; kind: string; overdue: boolean }> = [];
    for (const row of rows) {
      const offset = daysBetween(asOf, row.due_date); // >0 upcoming, 0 today, <0 overdue
      let kind: string | null = null;
      let overdue = false;
      if (offset > 0 && before.includes(offset)) kind = `due_in_${offset}`;
      else if (offset === 0) kind = 'due_today';
      else if (offset < 0) {
        const late = -offset;
        if (late === 1 || (every > 0 && late % every === 0)) {
          kind = `overdue_d${late}`;
          overdue = true;
        }
      }
      if (!kind) continue;
      try {
        await this.prisma.studentFeeReminderLog.create({ data: { institute_id: instituteId, charge_id: row.charge_id, kind, sent_on: asOf } });
        fresh.push({ row, kind, overdue });
      } catch (err) {
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err; // already sent
      }
    }

    // One message per student per kind of reminder, listing everything that is due.
    const groups = new Map<string, Array<{ row: DueRow; kind: string; overdue: boolean }>>();
    for (const f of fresh) {
      const key = `${f.row.confirmation_id}:${f.overdue ? 'overdue' : 'due'}`;
      groups.set(key, [...(groups.get(key) ?? []), f]);
    }
    const queue = [...groups.values()].flatMap((items) => {
      const first = items[0].row;
      const overdue = items[0].overdue;
      const lines = items.map((i) => `${i.row.label} ₹${num(i.row.due).toFixed(2)} (due ${isoDate(i.row.due_date)})`).join('; ');
      const message = overdue
        ? `Fee overdue for ${first.student_name} (${first.enrollment_number}): ${lines}. Please pay at the earliest.`
        : `Fee reminder for ${first.student_name} (${first.enrollment_number}): ${lines}.`;
      return feeRecipients({ email: first.email, phone: first.phone, guardian_contact: first.guardian_contact }).map((r) => ({
        instituteId,
        entityType: ADM_ENTITY.FEE_CHARGE,
        entityId: first.charge_id,
        eventType: overdue ? 'fee_overdue_reminder' : 'fee_due_reminder',
        recipient: r.recipient,
        channel: r.channel,
        message,
      }));
    });
    await this.notifications.queueMany(queue);
    return { reminders: fresh.length, students: groups.size };
  }
}
