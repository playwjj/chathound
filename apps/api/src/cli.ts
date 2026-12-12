/**
 * Server-side recovery commands, for when nobody can sign in to fix it in the console:
 *   node dist/cli.js reset-two-factor <username>   remove the authenticator (lost phone)
 *   node dist/cli.js reset-password <username>     set a temporary password (printed once)
 *   node dist/cli.js unlock <username>             clear failed sign-in lockouts
 *   OLD_SECRET_KEY=<old> node dist/cli.js rotate-secret-key [--dry-run]
 *                                                  re-encrypt stored credentials with the new SECRET_KEY
 * With docker compose: docker compose exec api node dist/cli.js <command> <username>
 */
process.env.WORKER_ENABLED = 'false';

const [command, username] = process.argv.slice(2);
const usage = 'Usage: node dist/cli.js reset-two-factor|reset-password|unlock <username>\n       OLD_SECRET_KEY=<old> node dist/cli.js rotate-secret-key [--dry-run]';

if (command === 'rotate-secret-key') {
  // Runs before the app starts: the app itself would read credentials with the new key.
  const { loadConfig } = await import('./config.js');
  const { createDatabase } = await import('./db/database.js');
  const { rotateSecrets } = await import('./common/rotate-secrets.js');
  const cfg = loadConfig();
  const dryRun = process.argv.includes('--dry-run');
  const db = createDatabase(cfg.db);
  let exit = 0;
  try {
    const r = await rotateSecrets(db, process.env.OLD_SECRET_KEY ?? '', cfg.secretKey, { dryRun });
    const parts = Object.entries(r.rotated).map(([k, n]) => `${k} ${n}`);
    console.log(`${dryRun ? 'Dry run: would re-encrypt' : 'Re-encrypted'}: ${parts.join(', ') || 'nothing'}${r.alreadyNew ? ` (${r.alreadyNew} already on the new key)` : ''}.`);
    if (!dryRun) console.log('Restart ChatHound with the new SECRET_KEY. Existing sign-in sessions stay valid.');
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    exit = 1;
  } finally {
    await db.destroy();
  }
  process.exit(exit);
}

if (!command || !username || !['reset-two-factor', 'reset-password', 'unlock'].includes(command)) {
  console.error(usage);
  process.exit(2);
}

const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import('./app.module.js');
const { DATABASE } = await import('./db/database.js');
const { TwoFactorService } = await import('./auth/two-factor.service.js');
const { AuthService } = await import('./auth/auth.service.js');
const { AuditService } = await import('./audit/audit.service.js');
const { hashPassword } = await import('./auth/password.js');
const { randomToken } = await import('./common/ids.js');
const { SYSTEM_ACTOR } = await import('./auth/actor.js');

const ctx = await NestFactory.createApplicationContext(AppModule, { logger: ['error'] });
let code = 0;
try {
  const db = ctx.get(DATABASE) as import('./db/database.js').Database;
  const actor = { ...SYSTEM_ACTOR, name: 'cli' };
  const user = await db.selectFrom('users').select(['id', 'username']).where('username', '=', username).executeTakeFirst();
  if (!user) {
    console.error(`No user "${username}"`);
    code = 1;
  } else if (command === 'reset-two-factor') {
    await ctx.get(TwoFactorService).reset(actor, user.id);
    console.log(`Two-factor sign-in removed for ${username}. They sign in with their password and can set it up again.`);
  } else if (command === 'reset-password') {
    const temp = `Tmp-${randomToken(9)}7`;
    await db.updateTable('users').set({ password_hash: await hashPassword(temp), must_change_password: 1, updated_at: new Date() }).where('id', '=', user.id).execute();
    await db.deleteFrom('sessions').where('user_id', '=', user.id).execute();
    await ctx.get(AuthService).unlockSignIn(username);
    await ctx.get(AuditService).record(actor, { action: 'user.password_reset', entityType: 'user', entityId: user.id });
    console.log(`Temporary password for ${username}: ${temp}\nA new password must be chosen at the next sign-in.`);
  } else {
    const n = await ctx.get(AuthService).unlockSignIn(username);
    console.log(`Cleared ${n} sign-in lockout(s) for ${username}.`);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  code = 1;
} finally {
  await ctx.close();
}
process.exit(code);
