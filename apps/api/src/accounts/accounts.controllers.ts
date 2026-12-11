import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayUnique, IsArray, IsBoolean, IsDate, IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength, IsObject } from 'class-validator';
import type { Request, Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { AuditService } from '../audit/audit.service.js';
import { clientIp, CurrentActor, type Actor } from '../auth/actor.js';
import { AuthService, SESSION_COOKIE, type LoginResult } from '../auth/auth.service.js';
import { TwoFactorService } from '../auth/two-factor.service.js';
import { SettingsService, type RetentionPolicy } from '../settings/settings.service.js';
import { AllowPendingAccountSetup, Public, RequirePermissions } from '../auth/decorators.js';
import { PERMISSIONS } from '../auth/permissions.js';
import { PageQuery } from '../common/pagination.js';
import { AccountsService } from './accounts.service.js';

class LoginDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(64) username: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(256) password: string;
}
class ChangePasswordDto {
  @ApiProperty() @IsString() currentPassword: string;
  @ApiProperty() @IsString() @MaxLength(256) newPassword: string;
}
class SecondFactorDto {
  @ApiProperty({ description: 'The challenge from POST /auth/login' }) @IsString() @MaxLength(128) challenge: string;
  @ApiProperty({ description: '6-digit code from the authenticator app' }) @IsString() @MaxLength(16) code: string;
}
class CodeDto {
  @ApiProperty() @IsString() @MaxLength(16) code: string;
}
class PasswordDto {
  @ApiProperty() @IsString() @MaxLength(256) password: string;
}
class ProfileDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) displayName?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(['en', 'zh-CN']) language?: string;
  @ApiPropertyOptional({ enum: ['online', 'away'], description: 'Away agents get no auto-assigned conversations' }) @IsOptional() @IsIn(['online', 'away']) availability?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() emailOnMention?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() emailOnAssign?: boolean;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly twoFactor: TwoFactorService,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  /** Sets the session cookie, or hands back a challenge for the code step. */
  private finish(r: LoginResult, res: Response) {
    if (r.twoFactorRequired) return { twoFactorRequired: true, challenge: r.challenge, challengeExpiresAt: r.challengeExpiresAt };
    res.cookie(SESSION_COOKIE, r.token, { httpOnly: true, sameSite: 'strict', secure: this.cfg.cookieSecure, path: '/', maxAge: this.cfg.sessionTtlHours * 3600_000 });
    return { expiresAt: r.expiresAt, mustChangePassword: r.mustChangePassword };
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.finish(await this.auth.login(dto.username, dto.password, clientIp(req), req.headers['user-agent'] ?? null), res);
  }

  /** Second step when the account uses two-factor sign-in. */
  @Public()
  @Post('login/second-factor')
  @HttpCode(200)
  async secondFactor(@Body() dto: SecondFactorDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.finish(await this.auth.loginSecondFactor(dto.challenge, dto.code, clientIp(req), req.headers['user-agent'] ?? null), res);
  }

  @AllowPendingAccountSetup()
  @Get('two-factor')
  twoFactorStatus(@CurrentActor() actor: Actor) {
    return this.twoFactor.status(actor);
  }

  /** Start setup: the secret and an otpauth:// link for the QR code. */
  @AllowPendingAccountSetup()
  @Post('two-factor/setup')
  @HttpCode(200)
  twoFactorSetup(@CurrentActor() actor: Actor) {
    return this.twoFactor.setup(actor);
  }

  @AllowPendingAccountSetup()
  @Post('two-factor/enable')
  @HttpCode(200)
  twoFactorEnable(@CurrentActor() actor: Actor, @Body() dto: CodeDto) {
    return this.twoFactor.enable(actor, dto.code);
  }

  @Post('two-factor/disable')
  @HttpCode(204)
  async twoFactorDisable(@CurrentActor() actor: Actor, @Body() dto: PasswordDto) {
    await this.twoFactor.disable(actor, dto.password);
  }

  @AllowPendingAccountSetup()
  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentActor() actor: Actor, @Res({ passthrough: true }) res: Response) {
    if (actor.sessionId) await this.auth.logout(actor.sessionId);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  @AllowPendingAccountSetup()
  @Get('me')
  me(@CurrentActor() actor: Actor) {
    return this.auth.me(actor);
  }

  @Patch('me')
  updateMe(@CurrentActor() actor: Actor, @Body() dto: ProfileDto) {
    return this.auth.updateProfile(actor, dto);
  }

  @AllowPendingAccountSetup()
  @Put('password')
  @HttpCode(204)
  async changePassword(@CurrentActor() actor: Actor, @Body() dto: ChangePasswordDto) {
    await this.auth.changePassword(actor, dto.currentPassword, dto.newPassword);
  }
}

class CreateUserDto {
  @ApiProperty() @IsString() @MaxLength(64) username: string;
  @ApiProperty() @IsString() @MaxLength(128) displayName: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiProperty() @IsString() @MaxLength(256) password: string;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayUnique() @IsString({ each: true }) roleIds: string[];
  @ApiPropertyOptional({ type: [String], description: 'Stores this agent works on; empty = all stores' }) @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true }) storeIds?: string[];
}
class UpdateUserDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) displayName?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true }) roleIds?: string[];
  @ApiPropertyOptional({ type: [String], description: 'Stores this agent works on; empty = all stores' }) @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true }) storeIds?: string[];
  @ApiPropertyOptional({ description: 'Temporary password; the agent sets their own at next sign-in' }) @IsOptional() @IsString() @MaxLength(256) password?: string;
}

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  /** Remove an agent's authenticator (lost phone). Signs them out everywhere. */
  @Post(':id/reset-two-factor')
  @HttpCode(204)
  @RequirePermissions('users.manage')
  async resetTwoFactor(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.twoFactor.reset(actor, id);
  }

  @Get()
  @RequirePermissions('users.manage')
  list() {
    return this.accounts.listUsers();
  }

  /** Active agents (for assignment and @mentions); any signed-in user. */
  @Get('directory')
  directory() {
    return this.accounts.directory();
  }

  @Post()
  @RequirePermissions('users.manage')
  create(@CurrentActor() actor: Actor, @Body() dto: CreateUserDto) {
    return this.accounts.createUser(actor, dto);
  }

  @Patch(':id')
  @RequirePermissions('users.manage')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateUserDto) {
    return this.accounts.updateUser(actor, id, dto);
  }
}

class RoleDto {
  @ApiProperty() @IsString() @MaxLength(64) code: string;
  @ApiProperty() @IsString() @MaxLength(128) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(512) description?: string;
  @ApiProperty({ type: [String] }) @IsArray() @IsString({ each: true }) permissions: string[];
}
class UpdateRoleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(512) description?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsString({ each: true }) permissions?: string[];
}

@ApiTags('roles')
@Controller('roles')
export class RolesController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @RequirePermissions('users.manage')
  list() {
    return this.accounts.listRoles();
  }

  @Get('permissions')
  permissions() {
    return Object.entries(PERMISSIONS).map(([code, description]) => ({ code, description }));
  }

  @Post()
  @RequirePermissions('roles.manage')
  create(@CurrentActor() actor: Actor, @Body() dto: RoleDto) {
    return this.accounts.createRole(actor, dto);
  }

  @Patch(':id')
  @RequirePermissions('roles.manage')
  update(@CurrentActor() actor: Actor, @Param('id') id: string, @Body() dto: UpdateRoleDto) {
    return this.accounts.updateRole(actor, id, dto);
  }
}

class TokenDto {
  @ApiProperty() @IsString() @MaxLength(128) name: string;
  @ApiProperty({ type: [String] }) @IsArray() @IsString({ each: true }) permissions: string[];
  @ApiPropertyOptional() @IsOptional() @Type(() => Date) @IsDate() expiresAt?: Date;
}

@ApiTags('tokens')
@Controller('tokens')
@RequirePermissions('tokens.manage')
export class TokensController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  list() {
    return this.accounts.listTokens();
  }

  /** The token value is returned once, here. */
  @Post()
  create(@CurrentActor() actor: Actor, @Body() dto: TokenDto) {
    return this.accounts.createToken(actor, dto);
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@CurrentActor() actor: Actor, @Param('id') id: string) {
    await this.accounts.revokeToken(actor, id);
  }
}

class AuditQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() entityType?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() entityId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() action?: string;
}

@ApiTags('audit')
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermissions('audit.read')
  list(@Query() q: AuditQuery) {
    return this.audit.list(q);
  }
}

class SettingsDto {
  @ApiPropertyOptional({ enum: ['off', 'optional', 'required'] }) @IsOptional() @IsIn(['off', 'optional', 'required']) twoFactor?: 'off' | 'optional' | 'required';
  @ApiPropertyOptional({ description: '{ conversationsDays, aiDetailsDays, auditDays }: days, or null to keep forever' }) @IsOptional() @IsObject() retention?: Partial<RetentionPolicy>;
}

/** Deployment-wide settings. */
@ApiTags('settings')
@Controller('settings')
export class SystemSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePermissions('users.manage')
  get() {
    return this.settings.get();
  }

  @Patch()
  @RequirePermissions('users.manage')
  update(@CurrentActor() actor: Actor, @Body() dto: SettingsDto) {
    return this.settings.update(actor, dto);
  }
}
