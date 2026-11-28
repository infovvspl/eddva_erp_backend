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
import { AttendanceAuthService } from './attendance-auth.service';
import { AttendanceDirectLoginDto } from './dto/direct-login.dto';
import { AttendanceJwtGuard } from './attendance-jwt.guard';
import { AttendanceUser } from './attendance-user.decorator';
import type { AttendancePlatformUser } from './attendance-auth.service';

@ApiTags('Attendance / Auth (SSO)')
@Controller('api/attendance/auth')
export class AttendanceAuthController {
  constructor(private readonly authService: AttendanceAuthService) {}

  @Get('sso')
  @ApiOperation({
    summary: 'Exchange EDDVA Institute Admin JWT for an Attendance JWT',
    description:
      'Frontend calls this upon redirect from EDDVA ERP, passing the EDDVA token in the query param string.',
  })
  @ApiQuery({ name: 'token', description: 'EDDVA JWT from localStorage' })
  @ApiResponse({ status: 200, description: 'SSO exchange successful. Returns attendance_token.' })
  @ApiResponse({ status: 401, description: 'Invalid or expired EDDVA token' })
  async ssoExchange(@Query('token') token: string) {
    if (!token) {
      throw new UnauthorizedException('Query parameter "token" is required');
    }
    return this.authService.exchangeSsoToken(token);
  }

  @Post('login')
  @ApiOperation({
    summary: 'Direct login for assigned Attendance users (Attendance Officer, Class Teacher, etc.)',
  })
  @ApiResponse({ status: 200, description: 'Login successful. Returns attendance_token.' })
  @ApiResponse({ status: 401, description: 'Invalid credentials' })
  async directLogin(@Body() dto: AttendanceDirectLoginDto) {
    return this.authService.directLogin(dto.username, dto.password, dto.institute_id);
  }

  @Get('me')
  @ApiBearerAuth()
  @UseGuards(AttendanceJwtGuard)
  @ApiOperation({ summary: 'Get current authenticated Attendance user info' })
  getMe(@AttendanceUser() user: AttendancePlatformUser) {
    return user;
  }
}
