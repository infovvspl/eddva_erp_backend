import { BadGatewayException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

export interface ErpMail {
  to: string;
  subject: string;
  text: string;
  replyTo?: string | null;
}

/**
 * Plain-text email through Resend's HTTP API (no extra library). `RESEND_API_KEY` + `RESEND_FROM_EMAIL` send for real;
 * `MAIL_DEV_MODE=true` only writes a log line (nothing leaves the server); with neither, nothing can be sent.
 */
@Injectable()
export class ErpMailService {
  private readonly logger = new Logger(ErpMailService.name);

  mode(env: NodeJS.ProcessEnv = process.env): 'resend' | 'log' | 'off' {
    if ((env.MAIL_DEV_MODE ?? '').trim().toLowerCase() === 'true') return 'log';
    return env.RESEND_API_KEY?.trim() && env.RESEND_FROM_EMAIL?.trim() ? 'resend' : 'off';
  }

  async send(mail: ErpMail): Promise<'sent' | 'logged'> {
    const mode = this.mode();
    if (mode === 'off') throw new ServiceUnavailableException('Email is not set up on this server');
    // the address and the text are personal: neither goes to the log
    if (mode === 'log') {
      this.logger.log(`MAIL_DEV_MODE: not sent (subject length ${mail.subject.length})`);
      return 'logged';
    }
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.RESEND_FROM_EMAIL!.trim(),
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
        ...(mail.replyTo ? { reply_to: mail.replyTo } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (!res?.ok) {
      this.logger.warn(`Email provider refused or did not answer (status ${res?.status ?? 'none'})`);
      throw new BadGatewayException('The email could not be sent');
    }
    return 'sent';
  }
}
