import type { Kysely } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import * as m0001 from './migrations/0001_init.js';
import * as m0002 from './migrations/0002_two_factor_imap.js';
import * as m0003 from './migrations/0003_csat.js';
import * as m0004 from './migrations/0004_sla.js';
import * as m0005 from './migrations/0005_imports.js';
import * as m0006 from './migrations/0006_availability.js';
import * as m0007 from './migrations/0007_notify_prefs.js';
import * as m0008 from './migrations/0008_attachment_owner.js';
import * as m0009 from './migrations/0009_original_text.js';
import * as m0010 from './migrations/0010_user_stores.js';
import * as m0011 from './migrations/0011_teams.js';
import * as m0012 from './migrations/0012_saved_views.js';
import * as m0013 from './migrations/0013_notifications.js';
import * as m0014 from './migrations/0014_event_relay.js';
import * as m0015 from './migrations/0015_list_indexes.js';
import * as m0016 from './migrations/0016_help_center.js';
import * as m0017 from './migrations/0017_custom_attributes.js';
import * as m0018 from './migrations/0018_visitor_identity.js';
import * as m0019 from './migrations/0019_attribute_index.js';
import * as m0020 from './migrations/0020_help_search_misses.js';
import * as m0021 from './migrations/0021_shipment_status.js';
import * as m0022 from './migrations/0022_article_language.js';
import * as m0023 from './migrations/0023_participants.js';
import * as m0024 from './migrations/0024_push_subscriptions.js';

/** Migrations are registered statically so the build output is self-contained. */
const migrations: Record<string, Migration> = {
  '0001_init': m0001,
  '0002_two_factor_imap': m0002,
  '0003_csat': m0003,
  '0004_sla': m0004,
  '0005_imports': m0005,
  '0006_availability': m0006,
  '0007_notify_prefs': m0007,
  '0008_attachment_owner': m0008,
  '0009_original_text': m0009,
  '0010_user_stores': m0010,
  '0011_teams': m0011,
  '0012_saved_views': m0012,
  '0013_notifications': m0013,
  '0014_event_relay': m0014,
  '0015_list_indexes': m0015,
  '0016_help_center': m0016,
  '0017_custom_attributes': m0017,
  '0018_visitor_identity': m0018,
  '0019_attribute_index': m0019,
  '0020_help_search_misses': m0020,
  '0021_shipment_status': m0021,
  '0022_article_language': m0022,
  '0023_participants': m0023,
  '0024_push_subscriptions': m0024,
};

class StaticProvider implements MigrationProvider {
  async getMigrations() {
    return migrations;
  }
}

export async function migrateToLatest(db: Kysely<any>): Promise<string[]> {
  const migrator = new Migrator({ db, provider: new StaticProvider() });
  const { error, results } = await migrator.migrateToLatest();
  if (error) throw error;
  return (results ?? []).filter((r) => r.status === 'Success').map((r) => r.migrationName);
}
