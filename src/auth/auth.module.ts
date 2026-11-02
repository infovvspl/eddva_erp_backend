import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { requireEnv } from '../common/utils/module-secret.util';
import { PlatformLinkController } from './platform/platform-link.controller';
import { PlatformInstitutesController } from './platform/platform-institutes.controller';
import { PlatformFeesController } from './platform/platform-fees.controller';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: requireEnv('JWT_SECRET'),
        signOptions: { expiresIn: '1d', algorithm: 'HS256' },
      }),
    }),
  ],
  controllers: [AuthController, PlatformLinkController, PlatformInstitutesController, PlatformFeesController],
  providers: [AuthService, JwtStrategy],
  exports: [AuthService, JwtStrategy, PassportModule, JwtModule],
})
export class AuthModule {}
