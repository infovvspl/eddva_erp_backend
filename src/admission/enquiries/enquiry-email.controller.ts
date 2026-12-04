import { BadRequestException, Body, Controller, Param, ParseIntPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ErpMailService } from '../../common/mail/erp-mail.service';
import { assertStaffEmailOn, assertUnderDailyLimit, EMAIL_NOTE, SendEmailDto } from '../../common/mail/staff-email';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import { PrismaService } from '../../prisma/prisma.service';
import { AdmissionInstituteAdminViewOnlyGuard } from '../auth/admission-institute-admin-view-only.guard';
import { AdmissionJwtGuard } from '../auth/admission-jwt.guard';
import { AdmissionPermissionsGuard } from '../auth/admission-permissions.guard';
import { AdmissionUser } from '../auth/admission-user.decorator';
import { RequirePermission } from '../auth/require-permissions.decorator';
import type { AdmActor } from '../common/adm-actor';
import { EnquiriesService } from './enquiries.service';

/** A Counsellor emails the person behind an admission enquiry. The email is recorded as a follow-up. */
@ApiTags('Admission / Enquiries & Leads')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AdmissionJwtGuard, AdmissionInstituteAdminViewOnlyGuard, AdmissionPermissionsGuard))
@Controller('api/admission/enquiries')
export class AdmissionEnquiryEmailController {
  constructor(
    private readonly enquiries: EnquiriesService,
    private readonly mail: ErpMailService,
    private readonly prisma: PrismaService,
  ) {}

  @Post(':id/email')
  @RequirePlatformPermission('erp.admission.enquiry.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'followup' })
  @ApiOperation({ summary: 'Email the person behind the enquiry (ERP_STAFF_EMAIL)' })
  async send(@AdmissionUser() user: AdmActor, @Param('id', ParseIntPipe) id: number, @Body() dto: SendEmailDto) {
    assertStaffEmailOn();
    // found only inside the caller's branches
    const enquiry = await this.enquiries.findOne(user, id);
    if (!enquiry.email) throw new BadRequestException('This enquiry has no email address');
    assertUnderDailyLimit(enquiry.followups);
    // the follow-up goes in first: it refuses a converted enquiry or a closed branch before anything is sent
    const followup = await this.enquiries.addFollowup(user, id, { followup_date: new Date().toISOString(), notes: EMAIL_NOTE.sending + dto.subject });
    const record = (note: string) => this.prisma.admissionEnquiryFollowup.update({ where: { followup_id: followup.followup_id }, data: { notes: note + dto.subject } });
    try {
      const status = await this.mail.send({ to: enquiry.email, subject: dto.subject, text: dto.message, replyTo: (user as { user_email?: string }).user_email });
      await record(EMAIL_NOTE[status]);
      return { status };
    } catch (error) {
      await record(EMAIL_NOTE.failed);
      throw error;
    }
  }
}
