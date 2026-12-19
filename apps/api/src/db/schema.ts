import type { ColumnType, Generated } from 'kysely';

/** Row types for Kysely. Keep in sync with migrations. */
type Ts = Date;
type Bool = number;

export interface UsersTable {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  password_hash: string;
  language: Generated<string>;
  is_active: Bool;
  must_change_password: Bool;
  last_login_at: Ts | null;
  totp_secret: Generated<string | null>;
  totp_pending_secret: Generated<string | null>;
  totp_enabled_at: Generated<Ts | null>;
  totp_last_step: Generated<number | null>;
  availability: Generated<string>;
  last_assigned_at: Generated<Ts | null>;
  notify_email_mention: Generated<Bool>;
  notify_email_assign: Generated<Bool>;
  created_at: Ts;
  updated_at: Ts;
}

export interface LoginChallengesTable {
  id: string;
  user_id: string;
  ip: string | null;
  user_agent: string | null;
  attempts: number;
  created_at: Ts;
  expires_at: Ts;
}

export interface AppSettingsTable {
  name: string;
  value: string;
  updated_at: Ts;
}

export interface RolesTable {
  id: string;
  code: string;
  name: string;
  description: string | null;
  is_system: Bool;
  permissions: string;
  created_at: Ts;
  updated_at: Ts;
}

export interface UserRolesTable {
  user_id: string;
  role_id: string;
}

export interface EventRelayTable {
  id: Generated<number>;
  origin: string;
  payload: string;
  created_at: Ts;
}

export interface NotificationsTable {
  id: string;
  user_id: string;
  kind: string;
  conversation_id: string;
  message_id: string | null;
  actor_name: Generated<string>;
  text: Generated<string>;
  read_at: Ts | null;
  created_at: Ts;
}

export interface SavedViewsTable {
  id: string;
  owner_id: string;
  shared: Generated<number>;
  name: string;
  filters: string;
  position: Generated<number>;
  created_at: Ts;
  updated_at: Ts;
}

export interface TeamsTable {
  id: string;
  name: string;
  description: Generated<string>;
  auto_assign: Generated<number>;
  created_at: Ts;
  updated_at: Ts;
}

export interface TeamMembersTable {
  team_id: string;
  user_id: string;
}

export interface UserStoresTable {
  user_id: string;
  store_id: string;
}

export interface SessionsTable {
  id: string;
  user_id: string;
  ip: string | null;
  user_agent: string | null;
  created_at: Ts;
  last_seen_at: Ts;
  expires_at: Ts;
}

export interface ApiTokensTable {
  id: string;
  name: string;
  token_hash: string;
  token_prefix: string;
  permissions: string;
  created_by: string;
  expires_at: Ts | null;
  revoked_at: Ts | null;
  last_used_at: Ts | null;
  last_used_ip: string | null;
  created_at: Ts;
}

export interface AuditLogsTable {
  id: Generated<number>;
  actor_type: string;
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  changes: string | null;
  ip: string | null;
  created_at: Ts;
}

export interface LoginFailuresTable {
  id: string;
  username: string;
  ip: string | null;
  failures: number;
  reset_at: Ts;
}

export interface RateCountersTable {
  id: string;
  hits: number;
  reset_at: Ts;
}

export interface JobsTable {
  id: string;
  type: string;
  status: string;
  priority: number;
  payload: string;
  result: string | null;
  error: string | null;
  dedupe_key: string | null;
  attempts: number;
  max_attempts: number;
  run_after: Ts;
  locked_by: string | null;
  heartbeat_at: Ts | null;
  created_at: Ts;
  started_at: Ts | null;
  finished_at: Ts | null;
}

export interface JobLogsTable {
  id: Generated<number>;
  job_id: string;
  level: string;
  message: string;
  created_at: Ts;
}

export interface StoresTable {
  id: string;
  name: string;
  timezone: string;
  default_language: string;
  business_hours: string | null;
  auto_reply: string | null;
  ai_settings: string | null;
  help_slug: Generated<string | null>;
  help_center: Generated<string | null>;
  shipment_tracking: Generated<string | null>;
  archived_at: Ts | null;
  created_at: Ts;
  updated_at: Ts;
}

export interface ChannelsTable {
  id: string;
  store_id: string;
  kind: string;
  name: string;
  public_key: string;
  inbound_secret_hash: string | null;
  settings: string;
  secrets: string | null;
  is_active: Bool;
  imap_uid_validity: Generated<number | string | null>;
  imap_last_uid: Generated<number | string | null>;
  imap_last_poll_at: Generated<Ts | null>;
  imap_error: Generated<string | null>;
  created_at: Ts;
  updated_at: Ts;
}

export interface CustomersTable {
  id: string;
  store_id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  language: string | null;
  timezone: string | null;
  tags: string | null;
  note: string | null;
  custom_attributes: Generated<string | null>;
  created_at: Ts;
  updated_at: Ts;
}

export interface CustomerIdentitiesTable {
  id: string;
  store_id: string;
  customer_id: string;
  kind: string;
  value: string;
  verified: Bool;
  created_at: Ts;
}

export interface ExternalMappingsTable {
  id: string;
  connection_id: string;
  entity_type: string;
  external_id: string;
  local_id: string;
  created_at: Ts;
}

export interface ConversationsTable {
  id: string;
  number: Generated<number>;
  store_id: string;
  channel_id: string;
  customer_id: string;
  subject: string | null;
  status: string;
  priority: string;
  assignee_id: string | null;
  team_id: Generated<string | null>;
  snoozed_until: Ts | null;
  language: string | null;
  intent: string | null;
  intent_confidence: ColumnType<string | null, number | null, number | null>;
  ai_tier: string | null;
  needs_human: Bool;
  message_count: number;
  last_message_at: Ts;
  last_customer_message_at: Ts | null;
  customer_last_seen_at: Ts | null;
  first_response_at: Ts | null;
  resolved_at: Ts | null;
  sla_due_at: Generated<Ts | null>;
  sla_breached_at: Generated<Ts | null>;
  custom_attributes: Generated<string | null>;
  created_at: Ts;
  updated_at: Ts;
}

export interface ConversationTagsTable {
  conversation_id: string;
  tag: string;
}

export interface MessagesTable {
  id: string;
  conversation_id: string;
  kind: string;
  direction: string;
  sender_type: string;
  sender_id: string | null;
  sender_name: string | null;
  body_text: string;
  body_html: string | null;
  status: string | null;
  error: string | null;
  ai_run_id: string | null;
  mentions: string | null;
  email_message_id: string | null;
  email_in_reply_to: string | null;
  email_references: string | null;
  original_text: string | null;
  created_at: Ts;
  updated_at: Ts;
}

export interface AttachmentsTable {
  id: string;
  message_id: string | null;
  store_id: string;
  filename: string;
  content_type: string;
  size: number;
  file_key: string;
  uploaded_by: Generated<string | null>;
  created_at: Ts;
}

export interface MacrosTable {
  id: string;
  store_id: string | null;
  name: string;
  body: string;
  tags: string | null;
  created_by: string | null;
  created_at: Ts;
  updated_at: Ts;
}

export interface CommerceConnectionsTable {
  id: string;
  store_id: string;
  platform: string;
  name: string;
  base_url: string;
  credentials: string;
  webhook_key: string;
  status: string;
  last_sync_at: Ts | null;
  last_error: string | null;
  created_at: Ts;
  updated_at: Ts;
}

export interface OrderSnapshotsTable {
  id: string;
  store_id: string;
  connection_id: string;
  customer_id: string | null;
  external_id: string;
  order_number: string;
  email: string | null;
  status: string;
  financial_status: string | null;
  fulfillment_status: string | null;
  currency: string | null;
  total: ColumnType<string | null, number | string | null, number | string | null>;
  line_items: string;
  shipping_address: string | null;
  tracking: string | null;
  admin_url: string | null;
  placed_at: Ts | null;
  remote_updated_at: Ts | null;
  synced_at: Ts;
}

export interface KbArticlesTable {
  id: string;
  store_id: string;
  source: string;
  title: string;
  body: string;
  is_active: Bool;
  version: number;
  external_ref: string | null;
  is_public: Generated<Bool>;
  slug: Generated<string | null>;
  category: Generated<string | null>;
  language: Generated<string | null>;
  indexed_at: Ts | null;
  created_by: string | null;
  created_at: Ts;
  updated_at: Ts;
}

export interface AttributeDefinitionsTable {
  id: string;
  applies_to: string;
  key: string;
  label: string;
  type: string;
  options: string | null;
  description: string | null;
  position: Generated<number>;
  visitor_editable: Generated<number>;
  created_at: Ts;
  updated_at: Ts;
}

export interface AttributeIndexTable {
  target: string;
  record_id: string;
  key: string;
  value_text: string | null;
  value_num: number | null;
}

export interface PushSubscriptionsTable {
  id: string;
  user_id: string;
  endpoint: string;
  endpoint_hash: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  created_at: Ts;
  last_used_at: Ts | null;
}

export interface ConversationParticipantsTable {
  conversation_id: string;
  user_id: string;
  added_by: string | null;
  created_at: Ts;
}

export interface ShipmentStatusTable {
  store_id: string;
  tracking_number: string;
  provider: string;
  data: string | null;
  error: string | null;
  fetched_at: Ts;
}

export interface HelpSearchMissesTable {
  store_id: string;
  day: string;
  term: string;
  searches: Generated<number>;
}

export interface HelpStatsTable {
  store_id: string;
  article_id: Generated<string>;
  day: string;
  source: string;
  views: Generated<number>;
  helpful: Generated<number>;
  unhelpful: Generated<number>;
  searches: Generated<number>;
  deflections: Generated<number>;
}

export interface KbChunksTable {
  id: string;
  article_id: string;
  store_id: string;
  seq: number;
  content: string;
  embedding: string | null;
  embedding_model: string | null;
}

export interface AiRunsTable {
  id: string;
  store_id: string;
  conversation_id: string | null;
  message_id: string | null;
  purpose: string;
  model: string;
  intent: string | null;
  confidence: ColumnType<string | null, number | null, number | null>;
  tier: string | null;
  input_summary: string | null;
  context: string | null;
  tool_calls: string | null;
  output: string | null;
  citations: string | null;
  prompt_tokens: number;
  completion_tokens: number;
  cost: ColumnType<string, number, number>;
  latency_ms: number | null;
  disposition: string;
  error: string | null;
  created_at: Ts;
  updated_at: Ts;
}

export interface AutomationRulesTable {
  id: string;
  store_id: string;
  name: string;
  is_active: Bool;
  position: number;
  conditions: string;
  actions: string;
  created_at: Ts;
  updated_at: Ts;
}

export interface WebhooksTable {
  id: string;
  url: string;
  events: string;
  secret: string;
  is_active: Bool;
  created_at: Ts;
  updated_at: Ts;
}

export interface CsatSurveysTable {
  id: string;
  store_id: string;
  conversation_id: string;
  customer_id: string;
  assignee_id: string | null;
  token_hash: string;
  email: string;
  /** scheduled | sent | answered | cancelled */
  status: string;
  rating: number | null;
  comment: string | null;
  created_at: Ts;
  sent_at: Ts | null;
  responded_at: Ts | null;
}

export interface ImportRunsTable {
  id: string;
  store_id: string;
  channel_id: string;
  format: string;
  filename: string;
  file_key: string | null;
  options: string;
  /** queued | running | done | failed */
  status: string;
  stats: string | null;
  error: string | null;
  created_by: string | null;
  created_at: Ts;
  finished_at: Ts | null;
}

export interface DB {
  users: UsersTable;
  roles: RolesTable;
  user_roles: UserRolesTable;
  user_stores: UserStoresTable;
  teams: TeamsTable;
  saved_views: SavedViewsTable;
  notifications: NotificationsTable;
  event_relay: EventRelayTable;
  team_members: TeamMembersTable;
  sessions: SessionsTable;
  login_challenges: LoginChallengesTable;
  app_settings: AppSettingsTable;
  api_tokens: ApiTokensTable;
  audit_logs: AuditLogsTable;
  login_failures: LoginFailuresTable;
  rate_counters: RateCountersTable;
  jobs: JobsTable;
  job_logs: JobLogsTable;
  stores: StoresTable;
  channels: ChannelsTable;
  customers: CustomersTable;
  customer_identities: CustomerIdentitiesTable;
  external_mappings: ExternalMappingsTable;
  conversations: ConversationsTable;
  conversation_tags: ConversationTagsTable;
  messages: MessagesTable;
  attachments: AttachmentsTable;
  macros: MacrosTable;
  commerce_connections: CommerceConnectionsTable;
  order_snapshots: OrderSnapshotsTable;
  kb_articles: KbArticlesTable;
  kb_chunks: KbChunksTable;
  help_stats: HelpStatsTable;
  help_search_misses: HelpSearchMissesTable;
  shipment_status: ShipmentStatusTable;
  conversation_participants: ConversationParticipantsTable;
  push_subscriptions: PushSubscriptionsTable;
  attribute_definitions: AttributeDefinitionsTable;
  attribute_index: AttributeIndexTable;
  ai_runs: AiRunsTable;
  automation_rules: AutomationRulesTable;
  webhooks: WebhooksTable;
  csat_surveys: CsatSurveysTable;
  import_runs: ImportRunsTable;
}

import type { Selectable, Updateable } from 'kysely';
export type ConversationRow = Selectable<ConversationsTable>;
export type ConversationPatch = Updateable<ConversationsTable>;
export type OrderRow = Selectable<OrderSnapshotsTable>;
export type AiRunRow = Selectable<AiRunsTable>;
export type ChannelRow = Selectable<ChannelsTable>;
