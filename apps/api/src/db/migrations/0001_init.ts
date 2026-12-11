import { sql, type Kysely } from 'kysely';

/**
 * v1 schema. Conventions (same as CatalogHound): CHAR(26) ULID primary keys
 * (our own IDs; platform IDs live in external_mappings), DATETIME(3) in UTC,
 * JSON kept in LONGTEXT and parsed in the app, credentials AES-256-GCM
 * encrypted (SecretBox), audit append-only.
 */
const statements = [
  // ---------- platform: accounts, RBAC, sessions, tokens, audit ----------
  `CREATE TABLE users (
    id CHAR(26) NOT NULL PRIMARY KEY,
    username VARCHAR(64) NOT NULL,
    display_name VARCHAR(128) NOT NULL,
    email VARCHAR(255) NULL,
    password_hash VARCHAR(255) NOT NULL,
    language VARCHAR(16) NOT NULL DEFAULT 'en',
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    must_change_password TINYINT(1) NOT NULL DEFAULT 0,
    last_login_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_users_username (username)
  )`,
  `CREATE TABLE roles (
    id CHAR(26) NOT NULL PRIMARY KEY,
    code VARCHAR(64) NOT NULL,
    name VARCHAR(128) NOT NULL,
    description VARCHAR(512) NULL,
    is_system TINYINT(1) NOT NULL DEFAULT 0,
    permissions LONGTEXT NOT NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_roles_code (code)
  )`,
  `CREATE TABLE user_roles (
    user_id CHAR(26) NOT NULL,
    role_id CHAR(26) NOT NULL,
    PRIMARY KEY (user_id, role_id),
    CONSTRAINT fk_user_roles_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_user_roles_role FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE sessions (
    id CHAR(64) NOT NULL PRIMARY KEY,
    user_id CHAR(26) NOT NULL,
    ip VARCHAR(64) NULL,
    user_agent VARCHAR(255) NULL,
    created_at DATETIME(3) NOT NULL,
    last_seen_at DATETIME(3) NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    KEY ix_sessions_user (user_id),
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE api_tokens (
    id CHAR(26) NOT NULL PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    token_prefix VARCHAR(16) NOT NULL,
    permissions LONGTEXT NOT NULL,
    created_by CHAR(26) NOT NULL,
    expires_at DATETIME(3) NULL,
    revoked_at DATETIME(3) NULL,
    last_used_at DATETIME(3) NULL,
    last_used_ip VARCHAR(64) NULL,
    created_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_api_tokens_hash (token_hash),
    CONSTRAINT fk_api_tokens_user FOREIGN KEY (created_by) REFERENCES users(id)
  )`,
  `CREATE TABLE audit_logs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    actor_type VARCHAR(16) NOT NULL,
    actor_id CHAR(26) NULL,
    actor_name VARCHAR(128) NULL,
    action VARCHAR(64) NOT NULL,
    entity_type VARCHAR(64) NULL,
    entity_id VARCHAR(64) NULL,
    changes LONGTEXT NULL,
    ip VARCHAR(64) NULL,
    created_at DATETIME(3) NOT NULL,
    KEY ix_audit_entity (entity_type, entity_id),
    KEY ix_audit_created (created_at)
  )`,
  `CREATE TABLE login_failures (
    id CHAR(64) NOT NULL PRIMARY KEY,
    username VARCHAR(191) NOT NULL,
    ip VARCHAR(64) NULL,
    failures INT NOT NULL,
    reset_at DATETIME(3) NOT NULL,
    KEY ix_login_failures_username (username)
  )`,
  /** Generic fixed-window counters (widget anti-abuse, inbound limits). */
  `CREATE TABLE rate_counters (
    id CHAR(64) NOT NULL PRIMARY KEY,
    hits INT NOT NULL,
    reset_at DATETIME(3) NOT NULL,
    KEY ix_rate_counters_reset (reset_at)
  )`,
  `CREATE TABLE jobs (
    id CHAR(26) NOT NULL PRIMARY KEY,
    type VARCHAR(64) NOT NULL,
    status VARCHAR(16) NOT NULL,
    priority INT NOT NULL DEFAULT 0,
    payload LONGTEXT NOT NULL,
    result LONGTEXT NULL,
    error TEXT NULL,
    dedupe_key VARCHAR(191) NULL,
    attempts INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL DEFAULT 3,
    run_after DATETIME(3) NOT NULL,
    locked_by VARCHAR(128) NULL,
    heartbeat_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL,
    started_at DATETIME(3) NULL,
    finished_at DATETIME(3) NULL,
    KEY ix_jobs_claim (status, run_after, priority),
    KEY ix_jobs_dedupe (dedupe_key, status)
  )`,
  `CREATE TABLE job_logs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    job_id CHAR(26) NOT NULL,
    level VARCHAR(8) NOT NULL,
    message TEXT NOT NULL,
    created_at DATETIME(3) NOT NULL,
    KEY ix_job_logs_job (job_id),
    CONSTRAINT fk_job_logs_job FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,

  // ---------- stores and channels ----------
  `CREATE TABLE stores (
    id CHAR(26) NOT NULL PRIMARY KEY,
    name VARCHAR(128) NOT NULL,
    timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
    default_language VARCHAR(16) NOT NULL DEFAULT 'en',
    business_hours LONGTEXT NULL,
    auto_reply LONGTEXT NULL,
    ai_settings LONGTEXT NULL,
    archived_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL
  )`,
  `CREATE TABLE channels (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NOT NULL,
    kind VARCHAR(16) NOT NULL,
    name VARCHAR(128) NOT NULL,
    public_key VARCHAR(64) NOT NULL,
    inbound_secret_hash CHAR(64) NULL,
    settings LONGTEXT NOT NULL,
    secrets LONGTEXT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_channels_public_key (public_key),
    KEY ix_channels_store (store_id),
    CONSTRAINT fk_channels_store FOREIGN KEY (store_id) REFERENCES stores(id)
  )`,

  // ---------- customers ----------
  `CREATE TABLE customers (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NOT NULL,
    name VARCHAR(255) NULL,
    email VARCHAR(255) NULL,
    phone VARCHAR(64) NULL,
    language VARCHAR(16) NULL,
    timezone VARCHAR(64) NULL,
    tags LONGTEXT NULL,
    note TEXT NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_customers_email (store_id, email),
    KEY ix_customers_name (store_id, name),
    CONSTRAINT fk_customers_store FOREIGN KEY (store_id) REFERENCES stores(id)
  )`,
  /** How a customer was recognised on a channel. Merge only on explicit identifiers. */
  `CREATE TABLE customer_identities (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NOT NULL,
    customer_id CHAR(26) NOT NULL,
    kind VARCHAR(32) NOT NULL,
    value VARCHAR(191) NOT NULL,
    verified TINYINT(1) NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_customer_identities (store_id, kind, value),
    KEY ix_customer_identities_customer (customer_id),
    CONSTRAINT fk_customer_identities_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
  )`,
  /** Platform IDs (Shopify customer 123, Woo order 456) mapped to our IDs. */
  `CREATE TABLE external_mappings (
    id CHAR(26) NOT NULL PRIMARY KEY,
    connection_id CHAR(26) NOT NULL,
    entity_type VARCHAR(32) NOT NULL,
    external_id VARCHAR(191) NOT NULL,
    local_id CHAR(26) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_external_mappings (connection_id, entity_type, external_id),
    KEY ix_external_mappings_local (entity_type, local_id)
  )`,

  // ---------- conversations ----------
  `CREATE TABLE conversations (
    id CHAR(26) NOT NULL PRIMARY KEY,
    number INT UNSIGNED NOT NULL AUTO_INCREMENT,
    store_id CHAR(26) NOT NULL,
    channel_id CHAR(26) NOT NULL,
    customer_id CHAR(26) NOT NULL,
    subject VARCHAR(500) NULL,
    status VARCHAR(16) NOT NULL,
    priority VARCHAR(16) NOT NULL DEFAULT 'normal',
    assignee_id CHAR(26) NULL,
    snoozed_until DATETIME(3) NULL,
    language VARCHAR(16) NULL,
    intent VARCHAR(64) NULL,
    intent_confidence DECIMAL(4,3) NULL,
    ai_tier CHAR(1) NULL,
    needs_human TINYINT(1) NOT NULL DEFAULT 0,
    message_count INT NOT NULL DEFAULT 0,
    last_message_at DATETIME(3) NOT NULL,
    last_customer_message_at DATETIME(3) NULL,
    customer_last_seen_at DATETIME(3) NULL,
    first_response_at DATETIME(3) NULL,
    resolved_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_conversations_number (number),
    KEY ix_conversations_inbox (store_id, status, last_message_at),
    KEY ix_conversations_assignee (assignee_id, status),
    KEY ix_conversations_customer (customer_id),
    CONSTRAINT fk_conversations_store FOREIGN KEY (store_id) REFERENCES stores(id),
    CONSTRAINT fk_conversations_channel FOREIGN KEY (channel_id) REFERENCES channels(id),
    CONSTRAINT fk_conversations_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
    CONSTRAINT fk_conversations_assignee FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE SET NULL
  )`,
  `CREATE TABLE conversation_tags (
    conversation_id CHAR(26) NOT NULL,
    tag VARCHAR(64) NOT NULL,
    PRIMARY KEY (conversation_id, tag),
    KEY ix_conversation_tags_tag (tag),
    CONSTRAINT fk_conversation_tags_conv FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE messages (
    id CHAR(26) NOT NULL PRIMARY KEY,
    conversation_id CHAR(26) NOT NULL,
    kind VARCHAR(16) NOT NULL,
    direction VARCHAR(8) NOT NULL,
    sender_type VARCHAR(16) NOT NULL,
    sender_id CHAR(26) NULL,
    sender_name VARCHAR(255) NULL,
    body_text MEDIUMTEXT NOT NULL,
    body_html MEDIUMTEXT NULL,
    status VARCHAR(16) NULL,
    error TEXT NULL,
    ai_run_id CHAR(26) NULL,
    mentions LONGTEXT NULL,
    email_message_id VARCHAR(500) NULL,
    email_in_reply_to VARCHAR(500) NULL,
    email_references TEXT NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    KEY ix_messages_conversation (conversation_id, created_at),
    KEY ix_messages_email_id (email_message_id(191)),
    FULLTEXT KEY ft_messages_body (body_text),
    CONSTRAINT fk_messages_conversation FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE attachments (
    id CHAR(26) NOT NULL PRIMARY KEY,
    message_id CHAR(26) NULL,
    store_id CHAR(26) NOT NULL,
    filename VARCHAR(255) NOT NULL,
    content_type VARCHAR(128) NOT NULL,
    size INT UNSIGNED NOT NULL,
    file_key VARCHAR(255) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    KEY ix_attachments_message (message_id),
    CONSTRAINT fk_attachments_message FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE macros (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NULL,
    name VARCHAR(128) NOT NULL,
    body TEXT NOT NULL,
    tags LONGTEXT NULL,
    created_by CHAR(26) NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL
  )`,

  // ---------- commerce ----------
  `CREATE TABLE commerce_connections (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NOT NULL,
    platform VARCHAR(32) NOT NULL,
    name VARCHAR(128) NOT NULL,
    base_url VARCHAR(500) NOT NULL,
    credentials LONGTEXT NOT NULL,
    webhook_key VARCHAR(64) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'active',
    last_sync_at DATETIME(3) NULL,
    last_error TEXT NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_commerce_webhook_key (webhook_key),
    KEY ix_commerce_store (store_id),
    CONSTRAINT fk_commerce_store FOREIGN KEY (store_id) REFERENCES stores(id)
  )`,
  /** Read-only order snapshots. ChatHound never changes orders. */
  `CREATE TABLE order_snapshots (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NOT NULL,
    connection_id CHAR(26) NOT NULL,
    customer_id CHAR(26) NULL,
    external_id VARCHAR(191) NOT NULL,
    order_number VARCHAR(64) NOT NULL,
    email VARCHAR(255) NULL,
    status VARCHAR(32) NOT NULL,
    financial_status VARCHAR(32) NULL,
    fulfillment_status VARCHAR(32) NULL,
    currency VARCHAR(8) NULL,
    total DECIMAL(14,2) NULL,
    line_items LONGTEXT NOT NULL,
    shipping_address LONGTEXT NULL,
    tracking LONGTEXT NULL,
    admin_url VARCHAR(500) NULL,
    placed_at DATETIME(3) NULL,
    remote_updated_at DATETIME(3) NULL,
    synced_at DATETIME(3) NOT NULL,
    UNIQUE KEY uq_order_snapshots (connection_id, external_id),
    KEY ix_order_snapshots_customer (customer_id, placed_at),
    KEY ix_order_snapshots_email (store_id, email),
    KEY ix_order_snapshots_number (store_id, order_number),
    CONSTRAINT fk_order_snapshots_conn FOREIGN KEY (connection_id) REFERENCES commerce_connections(id) ON DELETE CASCADE
  )`,

  // ---------- knowledge base ----------
  `CREATE TABLE kb_articles (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NOT NULL,
    source VARCHAR(16) NOT NULL,
    title VARCHAR(500) NOT NULL,
    body MEDIUMTEXT NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    version INT NOT NULL DEFAULT 1,
    external_ref VARCHAR(191) NULL,
    indexed_at DATETIME(3) NULL,
    created_by CHAR(26) NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    KEY ix_kb_articles_store (store_id, source),
    UNIQUE KEY uq_kb_articles_ref (store_id, source, external_ref)
  )`,
  `CREATE TABLE kb_chunks (
    id CHAR(26) NOT NULL PRIMARY KEY,
    article_id CHAR(26) NOT NULL,
    store_id CHAR(26) NOT NULL,
    seq INT NOT NULL,
    content TEXT NOT NULL,
    embedding LONGTEXT NULL,
    embedding_model VARCHAR(128) NULL,
    KEY ix_kb_chunks_store (store_id),
    FULLTEXT KEY ft_kb_chunks_content (content),
    CONSTRAINT fk_kb_chunks_article FOREIGN KEY (article_id) REFERENCES kb_articles(id) ON DELETE CASCADE
  )`,

  // ---------- AI ----------
  `CREATE TABLE ai_runs (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NOT NULL,
    conversation_id CHAR(26) NULL,
    message_id CHAR(26) NULL,
    purpose VARCHAR(16) NOT NULL,
    model VARCHAR(128) NOT NULL,
    intent VARCHAR(64) NULL,
    confidence DECIMAL(4,3) NULL,
    tier CHAR(1) NULL,
    input_summary TEXT NULL,
    context LONGTEXT NULL,
    tool_calls LONGTEXT NULL,
    output MEDIUMTEXT NULL,
    citations LONGTEXT NULL,
    prompt_tokens INT NOT NULL DEFAULT 0,
    completion_tokens INT NOT NULL DEFAULT 0,
    cost DECIMAL(12,6) NOT NULL DEFAULT 0,
    latency_ms INT NULL,
    disposition VARCHAR(16) NOT NULL,
    error TEXT NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    KEY ix_ai_runs_store (store_id, created_at),
    KEY ix_ai_runs_conversation (conversation_id)
  )`,

  // ---------- automation ----------
  `CREATE TABLE automation_rules (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NOT NULL,
    name VARCHAR(128) NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    position INT NOT NULL DEFAULT 0,
    conditions LONGTEXT NOT NULL,
    actions LONGTEXT NOT NULL,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    KEY ix_automation_store (store_id, position)
  )`,

  // ---------- outbound webhooks ----------
  `CREATE TABLE webhooks (
    id CHAR(26) NOT NULL PRIMARY KEY,
    url VARCHAR(1000) NOT NULL,
    events LONGTEXT NOT NULL,
    secret LONGTEXT NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
