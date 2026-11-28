import { Body, Controller, Get, Param, ParseIntPipe, Post, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ParentAuthService, type ParentIdentity } from './parent-auth.service';
import { AllowBeforePasswordChange, FeeParent, ParentJwtGuard } from './parent-jwt.guard';
import { ParentPortalService } from './parent-portal.service';
import { FeeOnlineService } from './fee-online.service';
import { ParentChangePasswordDto, ParentCreateOrderDto, ParentLoginDto, ParentVerifyPaymentDto } from '../dto/parent.dto';

/**
 * The parent fee portal. A separate surface from the staff API: its own login,
 * its own token (which no staff route accepts), and every student-scoped call
 * is checked against the students linked to that parent.
 */
@ApiTags('Admission / Parent Fee Portal')
@Controller('api/admission/parent')
export class ParentPortalController {
  constructor(
    private readonly auth: ParentAuthService,
    private readonly portal: ParentPortalService,
    private readonly online: FeeOnlineService,
  ) {}

  @Post('auth/login')
  @ApiOperation({ summary: 'Parent sign-in (login name + password issued by the school)' })
  login(@Body() dto: ParentLoginDto) {
    return this.auth.login(dto);
  }

  @Get('me')
  @ApiBearerAuth()
  @UseGuards(ParentJwtGuard)
  @AllowBeforePasswordChange()
  me(@FeeParent() parent: ParentIdentity) {
    return parent;
  }

  @Post('change-password')
  @ApiBearerAuth()
  @UseGuards(ParentJwtGuard)
  @AllowBeforePasswordChange()
  @ApiOperation({ summary: 'Replace the temporary password' })
  changePassword(@FeeParent() parent: ParentIdentity, @Body() dto: ParentChangePasswordDto) {
    return this.auth.changePassword(parent, dto);
  }

  @Get('students')
  @ApiBearerAuth()
  @UseGuards(ParentJwtGuard)
  @ApiOperation({ summary: 'My children and where their fees stand' })
  students(@FeeParent() parent: ParentIdentity) {
    return this.portal.students(parent);
  }

  @Get('students/:id/fees')
  @ApiBearerAuth()
  @UseGuards(ParentJwtGuard)
  @ApiOperation({ summary: 'Fee details, outstanding dues, payment history and payment options for one child' })
  @ApiParam({ name: 'id', example: 1 })
  fees(@FeeParent() parent: ParentIdentity, @Param('id', ParseIntPipe) id: number) {
    return this.portal.studentFees(parent, id);
  }

  @Post('students/:id/pay/order')
  @ApiBearerAuth()
  @UseGuards(ParentJwtGuard)
  @ApiOperation({ summary: 'Start an online payment: create a gateway order for the chosen dues' })
  @ApiParam({ name: 'id', example: 1 })
  createOrder(@FeeParent() parent: ParentIdentity, @Param('id', ParseIntPipe) id: number, @Body() dto: ParentCreateOrderDto) {
    return this.online.createOrder(parent, id, dto);
  }

  @Post('students/:id/pay/verify')
  @ApiBearerAuth()
  @UseGuards(ParentJwtGuard)
  @ApiOperation({ summary: 'Verify the gateway payment and record it; returns the receipt' })
  @ApiParam({ name: 'id', example: 1 })
  verify(@FeeParent() parent: ParentIdentity, @Param('id', ParseIntPipe) id: number, @Body() dto: ParentVerifyPaymentDto) {
    return this.online.verify(parent, id, dto);
  }

  @Get('payments/:paymentId/receipt')
  @ApiBearerAuth()
  @UseGuards(ParentJwtGuard)
  @ApiParam({ name: 'paymentId', example: 1 })
  receipt(@FeeParent() parent: ParentIdentity, @Param('paymentId', ParseIntPipe) paymentId: number) {
    return this.portal.receipt(parent, paymentId);
  }

  @Get('payments/:paymentId/receipt.pdf')
  @ApiBearerAuth()
  @UseGuards(ParentJwtGuard)
  @ApiParam({ name: 'paymentId', example: 1 })
  async receiptPdf(@FeeParent() parent: ParentIdentity, @Param('paymentId', ParseIntPipe) paymentId: number, @Res() res: Response) {
    const { filename, buffer } = await this.portal.receiptPdf(parent, paymentId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }

  @Get('notifications')
  @ApiBearerAuth()
  @UseGuards(ParentJwtGuard)
  @ApiOperation({ summary: 'Due-date reminders and payment confirmations' })
  notifications(@FeeParent() parent: ParentIdentity) {
    return this.portal.notifications(parent);
  }
}
