import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CrmTasksService } from '../activities/tasks.service';
import { CrmDutyService } from '../field/duty.service';

/**
 * Background sweeps on the app's existing @nestjs/schedule setup. Both are idempotent and
 * guarded against overlapping runs:
 *  - reminders (every minute): tells the assignee a follow-up / meeting is coming up — once;
 *  - escalation (every 10 minutes): pushes overdue follow-ups to the owner's manager, then to
 *    the administrators, according to the timings in the CRM settings;
 *  - duty (every 10 minutes): takes people off duty once the tracking hours are over.
 */
@Injectable()
export class CrmScheduler {
  private readonly logger = new Logger(CrmScheduler.name);
  private reminding = false;
  private escalating = false;

  constructor(
    private readonly tasks: CrmTasksService,
    private readonly duty: CrmDutyService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async endOfTrackingHours() {
    try {
      const r = await this.duty.closeExpiredSessions();
      if (r.closed > 0) this.logger.log(`Ended ${r.closed} duty period(s)`);
    } catch (err) {
      this.logger.error('Duty sweep failed', err as Error);
    }
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async reminders() {
    if (this.reminding) return;
    this.reminding = true;
    try {
      const r = await this.tasks.processReminders();
      if (r.sent > 0) this.logger.log(`Sent ${r.sent} follow-up reminder(s)`);
    } catch (err) {
      this.logger.error('Reminder sweep failed', err as Error);
    } finally {
      this.reminding = false;
    }
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async escalations() {
    if (this.escalating) return;
    this.escalating = true;
    try {
      const r = await this.tasks.processEscalations();
      if (r.escalated > 0)
        this.logger.log(`Escalated ${r.escalated} overdue follow-up(s)`);
    } catch (err) {
      this.logger.error('Escalation sweep failed', err as Error);
    } finally {
      this.escalating = false;
    }
  }
}
