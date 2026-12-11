import { sql, type Kysely } from 'kysely';

/** Agent teams (Chatwoot-style): conversations can belong to a team; auto-assignment can stay inside it. */
const statements = [
  `CREATE TABLE teams (
    id CHAR(26) NOT NULL PRIMARY KEY,
    name VARCHAR(80) NOT NULL,
    description VARCHAR(300) NOT NULL DEFAULT '',
    auto_assign TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY ux_teams_name (name)
  )`,
  `CREATE TABLE team_members (
    team_id CHAR(26) NOT NULL,
    user_id CHAR(26) NOT NULL,
    PRIMARY KEY (team_id, user_id),
    KEY ix_team_members_user (user_id),
    CONSTRAINT fk_team_members_team FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE,
    CONSTRAINT fk_team_members_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `ALTER TABLE conversations ADD COLUMN team_id CHAR(26) NULL AFTER assignee_id,
    ADD KEY ix_conversations_team (team_id, status, last_message_at),
    ADD CONSTRAINT fk_conversations_team FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE SET NULL`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
