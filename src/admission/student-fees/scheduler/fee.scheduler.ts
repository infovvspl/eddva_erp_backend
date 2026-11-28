import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { FEE_TIMEZONE } from '../common/fee-dates.util';
import { FeeLedgerService } from '../ledger/fee-ledger.service';
import { FeeRemindersService } from './fee-reminders.service';

/**
 * Daily fee jobs, on the school's clock. Both are idempotent, and correctness
 * never depends on them having run: a payment re-computes the student's late
 * fees itself, and reminders de-duplicate through their own log.
 */
@Injectable()
export class FeeScheduler {
  private readonly logger = new Logger(FeeScheduler.name);

  constructor(
    private readonly ledger: FeeLedgerService,
    private readonly reminders: FeeRemindersService,
  ) {}

  @Cron('0 15 0 * * *', { timeZone: FEE_TIMEZONE })
  async lateFees() {
    try {
      const r = await this.ledger.runLateFeeSweep();
      if (r.charges > 0) this.logger.log(`Late-fee sweep: ${r.charges} charge(s) across ${r.students} student(s)`);
    } catch (err) {
      this.logger.error('Late-fee sweep failed', err as Error);
    }
  }

  @Cron('0 0 8 * * *', { timeZone: FEE_TIMEZONE })
  async dueReminders() {
    try {
      const r = await this.reminders.run();
      if (r.reminders > 0) this.logger.log(`Fee reminders: ${r.reminders} for ${r.students} student(s)`);
    } catch (err) {
      this.logger.error('Fee reminder run failed', err as Error);
    }
  }
}
