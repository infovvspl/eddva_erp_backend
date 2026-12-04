import { BadRequestException, Body, Controller, Param, ParseIntPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ErpMailService } from '../../common/mail/erp-mail.service';
import { assertStaffEmailOn, assertUnderDailyLimit, EMAIL_NOTE, SendEmailDto } from '../../common/mail/staff-email';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import { PrismaService } from '../../prisma/prisma.service';
import { FrontOfficeInstituteAdminViewOnlyGuard } from '../auth/front-office-institute-admin-view-only.guard';
import { FrontOfficeJwtGuard } from '../auth/front-office-jwt.guard';
import { FrontOfficePermissionsGuard } from '../auth/front-office-permissions.guard';
import { FrontOfficeUser } from '../auth/front-office-user.decorator';
import { RequirePermission } from '../auth/require-permissions.decorator';
import type { FoActor } from '../common/fo-actor';
import { EnquiriesService } from './enquiries.service';

/** The Front Desk emails an enquirer. The email is recorded as a follow-up on the enquiry. */
@ApiTags('Front Office / Enquiries')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(FrontOfficeJwtGuard, FrontOfficeInstituteAdminViewOnlyGuard, FrontOfficePermissionsGuard))
@Controller('api/front-office/enquiries')
export class FrontOfficeEnquiryEmailController {
  constructor(
    private readonly enquiries: EnquiriesService,
    private readonly mail: ErpMailService,
    private readonly prisma: PrismaService,
  ) {}

  @Post(':id/email')
  @RequirePlatformPermission('erp.front_office.enquiry.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'enquiries', action: 'followup' })
  @ApiOperation({ summary: 'Email the enquirer (ERP_STAFF_EMAIL)' })
  async send(@Param('id', ParseIntPipe) id: number, @Body() dto: SendEmailDto, @FrontOfficeUser() user: FoActor) {
    assertStaffEmailOn();
    // found only inside the caller's branches
    const enquiry = await this.enquiries.findOne(user.institute_id, id, user);
    if (!enquiry.email) throw new BadRequestException('This enquiry has no email address');
    assertUnderDailyLimit(enquiry.followups);
    // the follow-up goes in first: it refuses a closed enquiry or a closed branch before anything is sent
    const followup = await this.enquiries.createFollowup(user.institute_id, id, { notes: EMAIL_NOTE.sending + dto.subject }, user.eddva_user_id, user);
    const record = (note: string) => this.prisma.frontOfficeEnquiryFollowup.update({ where: { followup_id: followup.followup_id }, data: { notes: note + dto.subject } });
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
