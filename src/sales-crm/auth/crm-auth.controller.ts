import {
  Controller,
  Get,
  Post,
  Query,
  Body,
  UseGuards,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
} from '@nestjs/swagger';
import { CrmAuthService } from './crm-auth.service';
import { CrmDirectLoginDto } from './dto/direct-login.dto';
import { CrmJwtGuard } from './crm-jwt.guard';
import { CrmUser } from './crm-user.decorator';
import type { CrmPlatformUser } from './crm-auth.service';

@ApiTags('Sales CRM / Auth (SSO)')
@Controller('api/sales-crm/auth')
export class CrmAuthController {
  constructor(private readonly authService: CrmAuthService) {}

  @Get('sso')
  @ApiOperation({
    summary: 'Exchange EDDVA Institute Admin JWT for a Sales CRM JWT',
    description:
      'Frontend calls this upon redirect from EDDVA ERP, passing the EDDVA token in the query param string.',
  })
  @ApiQuery({ name: 'token', description: 'EDDVA JWT from localStorage' })
  @ApiResponse({
    status: 200,
    description: 'SSO exchange successful. Returns crm_token.',
  })
  @ApiResponse({ status: 401, description: 'Invalid or expired EDDVA token' })
  async ssoExchange(@Query('token') token: string) {
    if (!token) {
      throw new UnauthorizedException('Query parameter "token" is required');
    }
    return this.authService.exchangeSsoToken(token);
  }

  @Post('login')
  @ApiOperation({
    summary:
      'Direct login for assigned Sales CRM users (Sales Manager, Salesperson, etc.)',
  })
  @ApiResponse({
    status: 200,
    description: 'Login successful. Returns crm_token.',
  })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  async directLogin(@Body() dto: CrmDirectLoginDto) {
    return this.authService.directLogin(
      dto.username,
      dto.password,
      dto.institute_id,
      dto.client,
    );
  }

  @Get('me')
  @ApiBearerAuth()
  @UseGuards(CrmJwtGuard)
  @ApiOperation({ summary: 'Get current authenticated Sales CRM user info' })
  getMe(@CrmUser() user: CrmPlatformUser) {
    return user;
  }
}
