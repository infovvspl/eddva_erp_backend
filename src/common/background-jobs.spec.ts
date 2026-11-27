import { ScheduleModule } from '@nestjs/schedule';
import { backgroundJobModules, backgroundJobsEnabled } from './background-jobs';

describe('ERP background jobs switch', () => {
  it('runs the jobs unless told not to, so dev and production are as before', () => {
    expect(backgroundJobsEnabled({})).toBe(true);
    expect(backgroundJobsEnabled({ ERP_BACKGROUND_JOBS: 'on' })).toBe(true);
    expect(backgroundJobModules({}).map((entry) => entry.module)).toEqual([ScheduleModule]);
  });

  it('loads no scheduler when switched off', () => {
    expect(backgroundJobsEnabled({ ERP_BACKGROUND_JOBS: ' OFF ' })).toBe(false);
    expect(backgroundJobModules({ ERP_BACKGROUND_JOBS: 'off' })).toEqual([]);
  });
});
