import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, invalid, notFound } from '../common/errors.js';
import { SecretBox } from '../common/secrets.js';
import { DATABASE, type Database } from '../db/database.js';
import { SettingsService } from '../settings/settings.service.js';
import type { Actor } from './actor.js';
import { verifyPassword } from './password.js';
import { newTotpSecret, otpauthUrl, verifyTotp } from './totp.js';

const ISSUER = 'ChatHound';

/** Setting up, confirming and removing an agent's authenticator app. */
@Injectable()
export class TwoFactorService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly box: SecretBox,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  private requireUser(actor: Actor): string {
    if (actor.kind !== 'user') throw new ApiError(HttpStatus.FORBIDDEN, 'forbidden', 'Only signed-in users have two-factor sign-in');
    return actor.id;
  }

  private async user(id: string) {
    const u = await this.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
    if (!u) throw notFound('User');
    return u;
  }

  async status(actor: Actor) {
    const u = await this.user(this.requireUser(actor));
    const { twoFactor } = await this.settings.get();
    return { policy: twoFactor, enabled: !!u.totp_secret, enabledAt: u.totp_enabled_at };
  }

  /** Step 1: a new secret to scan; it takes effect once a code from it is confirmed. */
  async setup(actor: Actor) {
    const id = this.requireUser(actor);
    if ((await this.settings.get()).twoFactor === 'off') throw invalid('Two-factor sign-in is turned off in the settings');
    const u = await this.user(id);
    if (u.totp_secret) throw invalid('Two-factor sign-in is already on. Turn it off first to use another device.');
    const secret = newTotpSecret();
    await this.db.updateTable('users').set({ totp_pending_secret: this.box.encrypt(secret), updated_at: new Date() }).where('id', '=', id).execute();
    return { secret, otpauthUrl: otpauthUrl(secret, u.username, ISSUER) };
  }

  /** Step 2: confirm with a code from the app. */
  async enable(actor: Actor, code: string) {
    const id = this.requireUser(actor);
    const u = await this.user(id);
    if (u.totp_secret) throw invalid('Two-factor sign-in is already on');
    if (!u.totp_pending_secret) throw invalid('Start the setup first');
    const step = verifyTotp(this.box.decrypt(u.totp_pending_secret), code, null);
    if (step === null) throw invalid('That code does not match. Check the time on your phone and try the newest code.');
    await this.db
      .updateTable('users')
      .set({ totp_secret: u.totp_pending_secret, totp_pending_secret: null, totp_enabled_at: new Date(), totp_last_step: step, updated_at: new Date() })
      .where('id', '=', id)
      .execute();
    await this.audit.record(actor, { action: 'user.two_factor_enabled', entityType: 'user', entityId: id });
    return this.status(actor);
  }

  /** Turn it off for oneself (password required); not while the settings require it. */
  async disable(actor: Actor, password: string) {
    const id = this.requireUser(actor);
    const u = await this.user(id);
    if (!(await verifyPassword(password, u.password_hash))) throw invalid('Current password is incorrect');
    if ((await this.settings.get()).twoFactor === 'required') {
      throw invalid('Two-factor sign-in is required for everyone. An administrator can reset it if you change phones.');
    }
    await this.clear(id);
    await this.audit.record(actor, { action: 'user.two_factor_disabled', entityType: 'user', entityId: id });
  }

  /** An administrator removes an agent's authenticator (lost phone); they sign in again. */
  async reset(actor: Actor, userId: string) {
    await this.user(userId);
    await this.clear(userId);
    await this.db.deleteFrom('sessions').where('user_id', '=', userId).execute();
    await this.audit.record(actor, { action: 'user.two_factor_reset', entityType: 'user', entityId: userId });
  }

  private async clear(id: string) {
    await this.db
      .updateTable('users')
      .set({ totp_secret: null, totp_pending_secret: null, totp_enabled_at: null, totp_last_step: null, updated_at: new Date() })
      .where('id', '=', id)
      .execute();
  }
}
