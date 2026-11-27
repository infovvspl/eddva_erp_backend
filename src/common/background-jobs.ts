import { DynamicModule } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';

/**
 * The scheduled jobs (expiry sweeps, reminders, library fines, retries to the LMS) write to the database. Where two
 * servers share one database only one of them may run the jobs: set ERP_BACKGROUND_JOBS=off on the other.
 * Read from the process environment, because the module list is built before any .env file is loaded.
 */
export function backgroundJobsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.ERP_BACKGROUND_JOBS ?? '').trim().toLowerCase() !== 'off';
}

/** What the application imports: the scheduler, or nothing (no @Cron method ever runs without it). */
export function backgroundJobModules(env: NodeJS.ProcessEnv = process.env): DynamicModule[] {
  return backgroundJobsEnabled(env) ? [ScheduleModule.forRoot()] : [];
}
