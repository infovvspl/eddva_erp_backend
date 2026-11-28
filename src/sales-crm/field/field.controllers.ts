import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CrmJwtGuard } from '../auth/crm-jwt.guard';
import { CrmPermissionsGuard } from '../auth/crm-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { CrmUser } from '../auth/crm-user.decorator';
import type { CrmPlatformUser } from '../auth/crm-auth.service';
import {
  AcceptConsentDto,
  CrmDutyService,
  DutyStartDto,
  DutyStopDto,
  FieldSummaryQueryDto,
  LocationPointsDto,
  RouteQueryDto,
} from './duty.service';
import {
  CrmFieldRulesService,
  UpdateTrackingRulesDto,
} from './field-rules.service';
import {
  CallEventQueryDto,
  CallWebhookDto,
  CrmTelephonyService,
} from './telephony.service';
import {
  CancelVisitDto,
  CheckInDto,
  CheckOutDto,
  CrmVisitsService,
  ReviewVisitDto,
  SiteDto,
  SiteQueryDto,
  VisitPhotoDto,
  VisitQueryDto,
} from './visits.service';
import { MAX_PHOTO_BYTES } from './visit-photo-storage.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

@ApiTags('Sales CRM / Field tracking')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(CrmJwtGuard, CrmPermissionsGuard))
@Controller('api/sales-crm/field')
export class FieldController {
  constructor(
    private readonly duty: CrmDutyService,
    private readonly visits: CrmVisitsService,
  ) {}

  @Get('me')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({
    summary:
      'My tracking rules, consent, duty status, visit in progress and what I may do',
  })
  async me(@CrmUser() u: CrmPlatformUser) {
    return {
      ...(await this.duty.mine(u)),
      open_visit: await this.visits.openVisitOf(
        u.institute_id,
        u.eddva_user_id,
      ),
    };
  }

  @Post('consent')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @ApiOperation({ summary: 'Accept the current location-tracking terms' })
  accept(@CrmUser() u: CrmPlatformUser, @Body() dto: AcceptConsentDto) {
    return this.duty.acceptConsent(u, dto);
  }

  // No permission needed beyond signing in: withdrawing consent must always be possible.
  @Post('consent/withdraw')
  @ApiOperation({ summary: 'Withdraw consent; recording stops at once' })
  withdraw(@CrmUser() u: CrmPlatformUser) {
    return this.duty.withdrawConsent(u);
  }

  @Post('duty/start')
  @RequirePermission({ resource: 'field_location', action: 'share' })
  @ApiOperation({ summary: 'Go on duty (inside tracking hours, with consent)' })
  start(@CrmUser() u: CrmPlatformUser, @Body() dto: DutyStartDto) {
    return this.duty.start(u, dto);
  }

  // Also open to anyone signed in: stopping must never be blocked by a role change.
  @Post('duty/stop')
  @ApiOperation({ summary: 'Go off duty' })
  stop(@CrmUser() u: CrmPlatformUser, @Body() dto: DutyStopDto) {
    return this.duty.stop(u, dto);
  }

  @Post('duty/points')
  @RequirePermission({ resource: 'field_location', action: 'share' })
  @ApiOperation({
    summary:
      'Upload up to 500 location points; only those inside a duty period and tracking hours are kept',
  })
  points(@CrmUser() u: CrmPlatformUser, @Body() dto: LocationPointsDto) {
    return this.duty.addPoints(u, dto);
  }

  @Get('live')
  @RequirePermission({ resource: 'field_location', action: 'view' })
  @RequirePlatformPermission('erp.sales.field.location', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Last known position of everyone in my team who is on duty',
  })
  live(@CrmUser() u: CrmPlatformUser) {
    return this.duty.live(u);
  }

  @Get('route')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @RequirePlatformPermission('erp.sales.field.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      "One person's day: route with gaps marked, distances and visits (others need field_location:view)",
  })
  route(@CrmUser() u: CrmPlatformUser, @Query() q: RouteQueryDto) {
    return this.duty.route(u, q);
  }

  @Get('summary')
  @RequirePermission({ resource: 'dashboard', action: 'read' })
  @RequirePlatformPermission('erp.sales.field.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary:
      'Duty time, distance and visits per person and day (up to 31 days)',
  })
  summary(@CrmUser() u: CrmPlatformUser, @Query() q: FieldSummaryQueryDto) {
    return this.duty.summary(u, q);
  }

  // Sites
  @Get('sites')
  @RequirePermission({ resource: 'field_visits', action: 'read' })
  @RequirePlatformPermission('erp.sales.field.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Saved location of a lead or customer' })
  site(@CrmUser() u: CrmPlatformUser, @Query() q: SiteQueryDto) {
    return this.visits.getSite(u, q);
  }

  @Put('sites')
  @RequirePermission({ resource: 'field_visits', action: 'set_site' })
  @ApiOperation({
    summary: 'Set or move the saved location of a lead or customer',
  })
  setSite(@CrmUser() u: CrmPlatformUser, @Body() dto: SiteDto) {
    return this.visits.setSite(u, dto);
  }

  @Delete('sites/:id')
  @RequirePermission({ resource: 'field_rules', action: 'manage' })
  @RequirePlatformPermission('erp.sales.field.manage', { scope: 'all' })
  @ApiOperation({ summary: 'Remove a saved location' })
  removeSite(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.visits.removeSite(u, id);
  }

  // Visits
  @Get('visits')
  @RequirePermission({ resource: 'field_visits', action: 'read' })
  @RequirePlatformPermission('erp.sales.field.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Visits of my team, filterable by verification' })
  list(@CrmUser() u: CrmPlatformUser, @Query() q: VisitQueryDto) {
    return this.visits.list(u, q);
  }

  @Get('visits/:id')
  @RequirePermission({ resource: 'field_visits', action: 'read' })
  @RequirePlatformPermission('erp.sales.field.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'One visit with its photos and doubts' })
  visit(@CrmUser() u: CrmPlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.visits.get(u, id);
  }

  @Post('visits/check-in')
  @RequirePermission({ resource: 'field_visits', action: 'create' })
  @ApiOperation({
    summary:
      'GPS check-in at a lead or customer; the server applies the geofence',
  })
  checkIn(@CrmUser() u: CrmPlatformUser, @Body() dto: CheckInDto) {
    return this.visits.checkIn(u, dto);
  }

  @Post('visits/:ref/check-out')
  @RequirePermission({ resource: 'field_visits', action: 'create' })
  @ApiOperation({
    summary: 'GPS check-out (`ref` = visit id or the offline client_uuid)',
  })
  checkOut(
    @CrmUser() u: CrmPlatformUser,
    @Param('ref') ref: string,
    @Body() dto: CheckOutDto,
  ) {
    return this.visits.checkOut(u, ref, dto);
  }

  @Post('visits/:ref/cancel')
  @RequirePermission({ resource: 'field_visits', action: 'create' })
  @ApiOperation({ summary: 'Cancel a visit in progress, with a reason' })
  cancel(
    @CrmUser() u: CrmPlatformUser,
    @Param('ref') ref: string,
    @Body() dto: CancelVisitDto,
  ) {
    return this.visits.cancel(u, ref, dto);
  }

  @Post('visits/:ref/photos')
  @RequirePermission({ resource: 'field_visits', action: 'create' })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_PHOTO_BYTES, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Attach a photo to my visit (JPEG/PNG/WebP, ≤8MB)' })
  addPhoto(
    @CrmUser() u: CrmPlatformUser,
    @Param('ref') ref: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: VisitPhotoDto,
  ) {
    return this.visits.addPhoto(u, ref, file, dto);
  }

  @Get('visits/:id/photos/:photoId/file')
  @RequirePermission({ resource: 'field_visits', action: 'read' })
  @RequirePlatformPermission('erp.sales.field.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'The photo itself' })
  async photo(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('photoId', ParseIntPipe) photoId: number,
    @Res() res: Response,
  ) {
    const file = await this.visits.photoFile(u, id, photoId);
    res.type(file.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(file.absolutePath);
  }

  @Post('visits/:id/review')
  @RequirePermission({ resource: 'field_visits', action: 'review' })
  @RequirePlatformPermission('erp.sales.field.review', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: "Accept or reject somebody else's finished visit" })
  review(
    @CrmUser() u: CrmPlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewVisitDto,
  ) {
    return this.visits.review(u, id, dto);
  }
}

@ApiTags('Sales CRM / Field tracking rules')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(CrmJwtGuard, CrmPermissionsGuard))
@Controller('api/sales-crm/field-rules')
export class FieldRulesController {
  constructor(
    private readonly rules: CrmFieldRulesService,
    private readonly telephony: CrmTelephonyService,
  ) {}

  @Get()
  @RequirePermission({ resource: 'field_rules', action: 'manage' })
  @RequirePlatformPermission('erp.sales.field.manage', { scope: 'all' })
  @ApiOperation({
    summary: 'Tracking hours, geofence, photo and consent rules',
  })
  get(@CrmUser() u: CrmPlatformUser) {
    return this.rules.get(u.institute_id);
  }

  @Patch()
  @RequirePermission({ resource: 'field_rules', action: 'manage' })
  @RequirePlatformPermission('erp.sales.field.manage', { scope: 'all' })
  @ApiOperation({
    summary:
      'Change the rules. Changing the wording, hours or frequency asks everyone to consent again',
  })
  update(@CrmUser() u: CrmPlatformUser, @Body() dto: UpdateTrackingRulesDto) {
    return this.rules.update(u, dto);
  }

  @Post('telephony-token')
  @RequirePermission({ resource: 'field_rules', action: 'manage' })
  @RequirePlatformPermission('erp.sales.field.manage', { scope: 'all' })
  @ApiOperation({
    summary: 'Create (or replace) the call webhook token. Shown only once',
  })
  createToken(@CrmUser() u: CrmPlatformUser) {
    return this.rules.createTelephonyToken(u);
  }

  @Delete('telephony-token')
  @RequirePermission({ resource: 'field_rules', action: 'manage' })
  @RequirePlatformPermission('erp.sales.field.manage', { scope: 'all' })
  @ApiOperation({ summary: 'Switch the call webhook off' })
  revokeToken(@CrmUser() u: CrmPlatformUser) {
    return this.rules.revokeTelephonyToken(u);
  }

  @Get('calls')
  @RequirePermission({ resource: 'field_rules', action: 'manage' })
  @RequirePlatformPermission('erp.sales.field.manage', { scope: 'all' })
  @ApiOperation({
    summary: 'Calls received from the phone system and how each was matched',
  })
  calls(@CrmUser() u: CrmPlatformUser, @Query() q: CallEventQueryDto) {
    return this.telephony.list(u, q);
  }
}

/** Called by the cloud-telephony provider, so it has no user login — only the webhook token. */
@ApiTags('Sales CRM / Telephony webhook')
@Controller('api/sales-crm/telephony')
export class TelephonyWebhookController {
  constructor(private readonly svc: CrmTelephonyService) {}

  @Post('webhook')
  @HttpCode(200)
  @ApiHeader({ name: 'x-crm-webhook-token', required: true })
  @ApiOperation({ summary: 'Report a finished call. Safe to send twice' })
  receive(
    @Headers('x-crm-webhook-token') token: string | undefined,
    @Body() dto: CallWebhookDto,
  ) {
    return this.svc.receive(token, dto);
  }
}
