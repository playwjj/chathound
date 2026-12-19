<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { can, session } from '../session';
import { t } from '../i18n';

const route = useRoute();
const router = useRouter();
const tabs = computed(() =>
  [
    { key: 'stores', label: t('Stores'), perm: 'stores.manage', comp: defineAsyncComponent(() => import('./settings/StoresTab.vue')) },
    { key: 'channels', label: t('Channels'), perm: 'stores.manage', comp: defineAsyncComponent(() => import('./settings/ChannelsTab.vue')) },
    { key: 'commerce', label: t('Store connections'), perm: 'stores.manage', comp: defineAsyncComponent(() => import('./settings/CommerceTab.vue')) },
    { key: 'help', label: t('Help center'), perm: 'stores.manage', comp: defineAsyncComponent(() => import('./settings/HelpCenterTab.vue')) },
    { key: 'import', label: t('Import history'), perm: 'stores.manage', comp: defineAsyncComponent(() => import('./settings/ImportTab.vue')) },
    { key: 'ai', label: t('AI'), perm: 'ai.manage', comp: defineAsyncComponent(() => import('./settings/AiTab.vue')) },
    { key: 'trust', label: t('AI trust centre'), perm: 'ai.manage', comp: defineAsyncComponent(() => import('./settings/TrustTab.vue')) },
    { key: 'automation', label: t('Automation'), perm: 'automation.manage', comp: defineAsyncComponent(() => import('./settings/AutomationTab.vue')) },
    { key: 'attributes', label: t('Custom attributes'), perm: 'stores.manage', comp: defineAsyncComponent(() => import('./settings/AttributesTab.vue')) },
    { key: 'macros', label: t('Canned responses'), perm: 'inbox.read', comp: defineAsyncComponent(() => import('./settings/MacrosTab.vue')) },
    { key: 'webhooks', label: t('Webhooks'), perm: 'webhooks.manage', comp: defineAsyncComponent(() => import('./settings/WebhooksTab.vue')) },
    { key: 'health', label: t('System health'), perm: 'stores.manage', comp: defineAsyncComponent(() => import('./settings/HealthTab.vue')) },
    { key: 'agents', label: t('Agents'), perm: 'users.manage', comp: defineAsyncComponent(() => import('./settings/AgentsTab.vue')) },
    { key: 'teams', label: t('Teams'), perm: 'users.manage', comp: defineAsyncComponent(() => import('./settings/TeamsTab.vue')) },
    { key: 'retention', label: t('Data retention'), perm: 'users.manage', comp: defineAsyncComponent(() => import('./settings/RetentionTab.vue')) },
    { key: 'tokens', label: t('API tokens'), perm: 'tokens.manage', comp: defineAsyncComponent(() => import('./settings/TokensTab.vue')) },
    { key: 'audit', label: t('Audit log'), perm: 'audit.read', comp: defineAsyncComponent(() => import('./settings/AuditTab.vue')) },
  ].filter((x) => can(x.perm)),
);
const current = computed(() => tabs.value.find((x) => x.key === route.params.tab) ?? tabs.value[0]);
const needsStore = computed(() => current.value && !['stores', 'agents', 'teams', 'retention', 'tokens', 'audit', 'macros', 'webhooks', 'health'].includes(current.value.key) && !session.storeId);
</script>

<template>
  <div class="settings">
    <nav class="side">
      <div class="title">{{ t('Settings') }}</div>
      <button v-for="x in tabs" :key="x.key" :class="{ on: current?.key === x.key }" @click="router.push(`/settings/${x.key}`)">{{ x.label }}</button>
    </nav>
    <div class="body page">
      <el-empty v-if="!current" :description="t('You have no settings to manage.')" />
      <el-empty v-else-if="needsStore" :description="t('Create a store first.')" />
      <component :is="current.comp" v-else :key="`${current.key}-${session.storeId}`" />
    </div>
  </div>
</template>

<style scoped>
.settings { display: flex; height: 100%; }
.side { width: 200px; border-right: 1px solid var(--ch-border); background: var(--ch-surface); padding: 14px 10px; flex-shrink: 0; overflow: auto; }
.title { font-weight: 700; font-size: 16px; margin: 4px 8px 12px; }
.side button { display: block; width: 100%; text-align: left; background: none; border: 0; padding: 8px 10px; border-radius: 6px; color: var(--ch-text); cursor: pointer; font-size: 13px; }
.side button:hover { background: var(--ch-surface-2); }
.side button.on { background: var(--ch-brand-soft); color: var(--ch-brand); font-weight: 600; }
.body { flex: 1; min-width: 0; }
@media (max-width: 760px) {
  .settings { flex-direction: column; }
  .side { width: 100%; display: flex; overflow-x: auto; padding: 6px; border-right: 0; border-bottom: 1px solid var(--ch-border); }
  .title { display: none; }
  .side button { white-space: nowrap; width: auto; }
}
</style>
