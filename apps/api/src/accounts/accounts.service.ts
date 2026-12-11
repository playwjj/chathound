import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { conflict, invalid, notFound } from '../common/errors.js';
import { newId, randomToken, sha256 } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { toBool } from '../common/pagination.js';
import { hashPassword, validatePasswordStrength } from '../auth/password.js';
import { isPermission, PRESET_ROLES, WILDCARD } from '../auth/permissions.js';
import { TOKEN_PREFIX } from '../auth/auth.service.js';

/** Agents (users), roles and API tokens. */
@Injectable()
export class AccountsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  // ---------- roles ----------
  async ensurePresets() {
    const now = new Date();
    for (const r of PRESET_ROLES) {
      const existing = await this.db.selectFrom('roles').select('id').where('code', '=', r.code).executeTakeFirst();
      if (existing) {
        // Preset permissions follow the code (new permissions reach preset roles on upgrade).
        await this.db.updateTable('roles').set({ permissions: JSON.stringify(r.permissions), updated_at: now }).where('id', '=', existing.id).execute();
        continue;
      }
      await this.db
        .insertInto('roles')
        .values({ id: newId(), code: r.code, name: r.name, description: r.description, is_system: 1, permissions: JSON.stringify(r.permissions), created_at: now, updated_at: now })
        .execute();
    }
  }

  async listRoles() {
    const rows = await this.db.selectFrom('roles').selectAll().orderBy('created_at').execute();
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      description: r.description,
      isSystem: toBool(r.is_system),
      permissions: parseJson<string[]>(r.permissions, []),
    }));
  }

  private checkPermissions(perms: string[]) {
    const bad = perms.filter((p) => p !== WILDCARD && !isPermission(p));
    if (bad.length) throw invalid('Unknown permissions', { permissions: bad });
  }

  async createRole(actor: Actor, dto: { code: string; name: string; description?: string; permissions: string[] }) {
    this.checkPermissions(dto.permissions);
    if (dto.permissions.includes(WILDCARD)) throw invalid('Only the super admin role has every permission');
    const id = newId();
    const now = new Date();
    await this.db
      .insertInto('roles')
      .values({ id, code: dto.code, name: dto.name, description: dto.description ?? null, is_system: 0, permissions: JSON.stringify(dto.permissions), created_at: now, updated_at: now })
      .execute();
    await this.audit.record(actor, { action: 'role.created', entityType: 'role', entityId: id, changes: dto });
    return (await this.listRoles()).find((r) => r.id === id)!;
  }

  async updateRole(actor: Actor, id: string, dto: { name?: string; description?: string; permissions?: string[] }) {
    const role = await this.db.selectFrom('roles').selectAll().where('id', '=', id).executeTakeFirst();
    if (!role) throw notFound('Role');
    if (toBool(role.is_system)) throw conflict('Preset roles cannot be changed; create a custom role');
    if (dto.permissions) {
      this.checkPermissions(dto.permissions);
      if (dto.permissions.includes(WILDCARD)) throw invalid('Only the super admin role has every permission');
    }
    await this.db
      .updateTable('roles')
      .set({
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.permissions && { permissions: JSON.stringify(dto.permissions) }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    await this.audit.record(actor, { action: 'role.updated', entityType: 'role', entityId: id, changes: dto });
    return (await this.listRoles()).find((r) => r.id === id)!;
  }

  // ---------- users ----------
  async listUsers() {
    const users = await this.db.selectFrom('users').selectAll().orderBy('created_at').execute();
    const links = await this.db
      .selectFrom('user_roles')
      .innerJoin('roles', 'roles.id', 'user_roles.role_id')
      .select(['user_roles.user_id', 'roles.id', 'roles.code', 'roles.name'])
      .execute();
    return users.map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.display_name,
      email: u.email,
      language: u.language,
      isActive: toBool(u.is_active),
      lastLoginAt: u.last_login_at,
      roles: links.filter((l) => l.user_id === u.id).map((l) => ({ id: l.id, code: l.code, name: l.name })),
      createdAt: u.created_at,
    }));
  }

  /** Agents who can be assigned conversations (active users), for pickers and @mentions. */
  async directory() {
    const users = await this.db.selectFrom('users').select(['id', 'username', 'display_name', 'availability']).where('is_active', '=', 1).orderBy('display_name').execute();
    return users.map((u) => ({ id: u.id, username: u.username, displayName: u.display_name, availability: u.availability }));
  }

  async createUser(
    actor: Actor,
    dto: { username: string; displayName: string; email?: string; password: string; roleIds: string[] },
    opts: { mustChangePassword?: boolean; allowWeakPassword?: boolean } = {},
  ) {
    if (!/^[A-Za-z0-9_.-]{2,64}$/.test(dto.username)) throw invalid('Username may contain letters, digits, _ . - (2-64)');
    const weak = validatePasswordStrength(dto.password, dto.username);
    if (weak && !opts.allowWeakPassword) throw invalid(weak);
    await this.checkRoles(dto.roleIds);
    const id = newId();
    const now = new Date();
    await this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('users')
        .values({
          id,
          username: dto.username,
          display_name: dto.displayName,
          email: dto.email ?? null,
          password_hash: await hashPassword(dto.password),
          is_active: 1,
          // Admin-set passwords are temporary: the agent picks their own at first sign-in.
          must_change_password: opts.mustChangePassword ?? actor.kind !== 'system' ? 1 : 0,
          last_login_at: null,
          created_at: now,
          updated_at: now,
        })
        .execute();
      for (const roleId of dto.roleIds) await trx.insertInto('user_roles').values({ user_id: id, role_id: roleId }).execute();
      await this.audit.record(actor, { action: 'user.created', entityType: 'user', entityId: id, changes: { username: dto.username, roleIds: dto.roleIds } }, trx);
    });
    return (await this.listUsers()).find((u) => u.id === id)!;
  }

  private async checkRoles(roleIds: string[]) {
    if (!roleIds.length) return;
    const found = await this.db.selectFrom('roles').select('id').where('id', 'in', roleIds).execute();
    if (found.length !== new Set(roleIds).size) throw invalid('Unknown role');
  }

  async updateUser(actor: Actor, id: string, dto: { displayName?: string; email?: string | null; isActive?: boolean; roleIds?: string[]; password?: string }) {
    const user = await this.db.selectFrom('users').select(['id', 'username']).where('id', '=', id).executeTakeFirst();
    if (!user) throw notFound('User');
    if (id === actor.id && (dto.isActive === false || dto.roleIds)) throw invalid('You cannot deactivate yourself or change your own roles');
    if (dto.roleIds) await this.checkRoles(dto.roleIds);
    if (dto.password) {
      const weak = validatePasswordStrength(dto.password, user.username);
      if (weak) throw invalid(weak);
    }
    await this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('users')
        .set({
          ...(dto.displayName !== undefined && { display_name: dto.displayName }),
          ...(dto.email !== undefined && { email: dto.email }),
          ...(dto.isActive !== undefined && { is_active: dto.isActive ? 1 : 0 }),
          ...(dto.password && { password_hash: await hashPassword(dto.password), must_change_password: 1 }),
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .execute();
      if (dto.roleIds) {
        await trx.deleteFrom('user_roles').where('user_id', '=', id).execute();
        for (const roleId of dto.roleIds) await trx.insertInto('user_roles').values({ user_id: id, role_id: roleId }).execute();
      }
      if (dto.isActive === false || dto.password) await trx.deleteFrom('sessions').where('user_id', '=', id).execute();
      const { password: _p, ...logged } = dto;
      await this.audit.record(actor, { action: 'user.updated', entityType: 'user', entityId: id, changes: { ...logged, passwordReset: !!dto.password } }, trx);
    });
    return (await this.listUsers()).find((u) => u.id === id)!;
  }

  // ---------- API tokens ----------
  async listTokens() {
    const rows = await this.db.selectFrom('api_tokens').selectAll().orderBy('created_at', 'desc').execute();
    return rows.map((t) => ({
      id: t.id,
      name: t.name,
      prefix: t.token_prefix,
      permissions: parseJson<string[]>(t.permissions, []),
      createdBy: t.created_by,
      expiresAt: t.expires_at,
      revokedAt: t.revoked_at,
      lastUsedAt: t.last_used_at,
      createdAt: t.created_at,
    }));
  }

  async createToken(actor: Actor, dto: { name: string; permissions: string[]; expiresAt?: Date }) {
    if (actor.kind !== 'user') throw invalid('API tokens are created by signed-in users');
    this.checkPermissions(dto.permissions);
    if (dto.permissions.includes(WILDCARD)) throw invalid('List the permissions the token needs');
    const token = TOKEN_PREFIX + randomToken();
    const id = newId();
    await this.db
      .insertInto('api_tokens')
      .values({
        id,
        name: dto.name,
        token_hash: sha256(token),
        token_prefix: token.slice(0, 10),
        permissions: JSON.stringify(dto.permissions),
        created_by: actor.id,
        expires_at: dto.expiresAt ?? null,
        revoked_at: null,
        last_used_at: null,
        last_used_ip: null,
        created_at: new Date(),
      })
      .execute();
    await this.audit.record(actor, { action: 'token.created', entityType: 'api_token', entityId: id, changes: { name: dto.name, permissions: dto.permissions } });
    return { ...(await this.listTokens()).find((t) => t.id === id)!, token };
  }

  async revokeToken(actor: Actor, id: string) {
    const res = await this.db.updateTable('api_tokens').set({ revoked_at: new Date() }).where('id', '=', id).where('revoked_at', 'is', null).executeTakeFirst();
    if (!Number(res.numUpdatedRows)) throw notFound('Token');
    await this.audit.record(actor, { action: 'token.revoked', entityType: 'api_token', entityId: id });
  }
}
