import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AdmissionLookupService } from '../common/admission-lookup.service';
import { AdmissionAuditService } from '../common/admission-audit.service';
import { ADM_ENTITY } from '../common/admission-entities';
import type { AdmissionPlatformUser } from '../auth/admission-auth.service';
import { hashPaymentToken, paymentLinkDays } from './payment-token';

/**
 * The parent's no-login payment link: `/admission/pay/<application id>?t=<token>`. The token is 32 random bytes; only its
 * SHA-256 is stored, with an expiry (ADMISSION_PAYMENT_LINK_DAYS, default 30). Issuing a new link replaces the old one.
 * Before 19 Nov 2026 the link used the application number, which anyone could guess from the shared counters.
 */
@Injectable()
export class PaymentLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: AdmissionLookupService,
    private readonly audit: AdmissionAuditService,
  ) {}

  /** Issues (or replaces) the payment link of one of the staff member's institute's applications. Shown once. */
  async issue(actor: AdmissionPlatformUser, applicationId: number) {
    const application = await this.lookup.application(
      actor.institute_id,
      applicationId,
    );
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + paymentLinkDays() * 864e5);
    await this.prisma.admissionApplication.update({
      where: { application_id: application.application_id },
      data: {
        public_payment_token_hash: hashPaymentToken(token),
        public_payment_token_expires_at: expiresAt,
      },
    });
    await this.audit.log(actor, {
      entityType: ADM_ENTITY.APPLICATION,
      entityId: String(application.application_id),
      action: 'issue_payment_link',
      metadata: { expires_at: expiresAt.toISOString() },
    });
    return {
      path: `/admission/pay/${application.application_id}?t=${token}`,
      expires_at: expiresAt,
      note: 'Send this link to the parent. It is shown only now; issuing a new one stops this one.',
    };
  }
}
