import { sql, type Kysely } from 'kysely';

/**
 * Two-factor sign-in (TOTP, secrets encrypted with SECRET_KEY; a lost phone
 * is reset by an administrator), system settings, and IMAP polling state for
 * email channels.
 */
const statements = [
  `ALTER TABLE users
    ADD COLUMN totp_secret TEXT NULL,
    ADD COLUMN totp_pending_secret TEXT NULL,
    ADD COLUMN totp_enabled_at DATETIME(3) NULL,
    ADD COLUMN totp_last_step INT NULL`,
  `CREATE TABLE login_challenges (
    id CHAR(64) NOT NULL PRIMARY KEY,
    user_id CHAR(26) NOT NULL,
    ip VARCHAR(64) NULL,
    user_agent VARCHAR(255) NULL,
    attempts INT NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    KEY ix_login_challenges_expires (expires_at),
    CONSTRAINT fk_login_challenges_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE app_settings (
    name VARCHAR(64) NOT NULL PRIMARY KEY,
    value LONGTEXT NOT NULL,
    updated_at DATETIME(3) NOT NULL
  )`,
  `ALTER TABLE channels
    ADD COLUMN imap_uid_validity BIGINT NULL,
    ADD COLUMN imap_last_uid BIGINT NULL,
    ADD COLUMN imap_last_poll_at DATETIME(3) NULL,
    ADD COLUMN imap_error TEXT NULL`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
