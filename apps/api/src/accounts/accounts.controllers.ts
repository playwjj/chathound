import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayUnique, IsArray, IsBoolean, IsDate, IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { Request, Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { AuditService } from '../audit/audit.service.js';
import { clientIp, CurrentActor, type Actor } from '../auth/actor.js';
import { AuthService, SESSION_COOKIE } from '../auth/auth.service.js';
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
class ProfileDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) displayName?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(['en', 'zh-CN']) language?: string;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const r = await this.auth.login(dto.username, dto.password, clientIp(req), req.headers['user-agent'] ?? null);
    res.cookie(SESSION_COOKIE, r.token, { httpOnly: true, sameSite: 'strict', secure: this.cfg.cookieSecure, path: '/', maxAge: this.cfg.sessionTtlHours * 3600_000 });
    return { expiresAt: r.expiresAt, mustChangePassword: r.mustChangePassword };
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
}
class UpdateUserDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(128) displayName?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() email?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayUnique() @IsString({ each: true }) roleIds?: string[];
  @ApiPropertyOptional({ description: 'Temporary password; the agent sets their own at next sign-in' }) @IsOptional() @IsString() @MaxLength(256) password?: string;
}

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly accounts: AccountsService) {}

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
