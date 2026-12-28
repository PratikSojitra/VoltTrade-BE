import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { IsString, Length, MaxLength } from 'class-validator';
import type { Request, Response } from 'express';
import { COOKIE, Public, sessionCookie } from './auth.guard';
import { AuthService, SESSION_MS } from './auth.service';

class LoginDto {
  @IsString() @MaxLength(60) username: string;
  @IsString() @MaxLength(200) password: string;
}
class SetupDto {
  @IsString() @Length(1, 60) username: string;
  @IsString()
  @Length(12, 200, { message: 'The password needs at least 12 characters' })
  password: string;
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Tells the login page whether to show "Create your login" or "Log in". */
  @Public() @Get('state') state() {
    return { hasOwner: this.auth.username !== null };
  }

  @Public() @Post('setup') @HttpCode(200) async setup(
    @Body() body: SetupDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.setCookie(
      response,
      await this.auth.createOwner(body.username.trim(), body.password),
    );
    return { username: this.auth.username };
  }

  @Public() @Post('login') @HttpCode(200) async login(
    @Body() body: LoginDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.setCookie(
      response,
      await this.auth.login(body.username.trim(), body.password),
    );
    return { username: this.auth.username };
  }

  @Post('logout') @HttpCode(204) logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    this.auth.logout(sessionCookie(request));
    response.clearCookie(COOKIE, { path: '/' });
  }

  @Get('me') me() {
    return { username: this.auth.username };
  }

  /** No `secure`: the app runs on plain http, on this PC only. */
  private setCookie(response: Response, token: string): void {
    response.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      maxAge: SESSION_MS,
    });
  }
}
