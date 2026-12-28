import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuthService } from './auth.service';

export const COOKIE = 'vt_session';
const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const sessionCookie = (request: Request): unknown =>
  (request.cookies as Record<string, unknown> | undefined)?.[COOKIE];

/** Every route needs a login unless it is marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (
      isPublic ||
      this.auth.isValid(
        sessionCookie(context.switchToHttp().getRequest<Request>()),
      )
    )
      return true;
    throw new UnauthorizedException('Log in first');
  }
}
