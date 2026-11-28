import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { ParentAuthService, type ParentIdentity } from './parent-auth.service';

export interface ParentRequest extends Request {
  feeParent?: ParentIdentity;
}

const ALLOW_PASSWORD_CHANGE = 'fee_parent_allow_password_change';
/** Routes a parent may call before they have replaced their temporary password. */
export const AllowBeforePasswordChange = () => SetMetadata(ALLOW_PASSWORD_CHANGE, true);

@Injectable()
export class ParentJwtGuard implements CanActivate {
  constructor(
    private readonly auth: ParentAuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ParentRequest>();
    const header = req.headers.authorization;
    if (!header) throw new UnauthorizedException('Please sign in.');
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Invalid Authorization format.');

    const parent = await this.auth.authenticate(token);
    const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE, [context.getHandler(), context.getClass()]);
    if (parent.must_change_password && !allowed) {
      throw new ForbiddenException({ error: 'PASSWORD_CHANGE_REQUIRED', message: 'Please set a new password before continuing.' });
    }
    req.feeParent = parent;
    return true;
  }
}

export const FeeParent = createParamDecorator((_data: unknown, ctx: ExecutionContext): ParentIdentity => {
  return ctx.switchToHttp().getRequest<ParentRequest>().feeParent as ParentIdentity;
});
