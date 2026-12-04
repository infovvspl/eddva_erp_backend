import { HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** ERP_STAFF_EMAIL (default OFF): the Front Desk and Counsellors email the person behind an enquiry. */
export function staffEmailEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.ERP_STAFF_EMAIL ?? '').trim().toLowerCase() === 'true';
}
export function assertStaffEmailOn(): void {
  if (!staffEmailEnabled()) throw new NotFoundException('Cannot POST this route');
}

export class SendEmailDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim() : value))
  @IsString() @IsNotEmpty() @MaxLength(150)
  subject: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @IsNotEmpty() @MaxLength(5000)
  message: string;
}

export const EMAIL_NOTE = { sending: 'Email being sent: ', sent: 'Email sent: ', logged: 'Email recorded (not sent, development mode): ', failed: 'Email FAILED: ' };
export const EMAILS_PER_DAY = 5;

/** One person is not mailed more than a few times a day, whoever presses the button. */
export function assertUnderDailyLimit(followups: { notes: string; created_at: Date }[], now = new Date()): void {
  const since = now.getTime() - 24 * 60 * 60_000;
  const recent = followups.filter((f) => f.created_at.getTime() > since && (f.notes.startsWith(EMAIL_NOTE.sent) || f.notes.startsWith(EMAIL_NOTE.sending)));
  if (recent.length >= EMAILS_PER_DAY) {
    throw new HttpException(`This person has already been emailed ${EMAILS_PER_DAY} times in the last day`, HttpStatus.TOO_MANY_REQUESTS);
  }
}
