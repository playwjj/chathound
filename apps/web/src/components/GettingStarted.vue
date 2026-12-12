<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Flag } from '@element-plus/icons-vue';
import { api } from '../api';
import { session } from '../session';
import { t } from '../i18n';

type Step = { key: string; done: boolean; path: string };
const router = useRouter();
const route = useRoute();
const steps = ref<Step[]>([]);
const open = ref(false);
const KEY = 'chathound.onboarding.dismissed';
const dismissed = ref(false);
try {
  dismissed.value = localStorage.getItem(KEY) === '1';
} catch {
  /* private mode */
}

const TEXT: Record<string, [string, string]> = {
  store: ['Create your store', 'Name, timezone, business hours and reply-time targets.'],
  channel: ['Add a channel', 'The chat widget for your site, or a support mailbox.'],
  commerce: ['Connect your shop', 'Shopify or WooCommerce, so orders show next to each conversation.'],
  ai: ['Set up AI', 'Choose a model; AI drafts replies and answers simple questions.'],
  knowledge: ['Write knowledge articles', 'Shipping, returns, sizing: what AI and agents answer from.'],
  agents: ['Invite your team', 'Add agents and limit them to the stores they work on.'],
  responses: ['Add canned responses or rules', 'Saved replies, and automation for routing and tags.'],
  conversation: ['Get your first conversation', 'Send a test message through the widget or by email.'],
};
const done = computed(() => steps.value.filter((s) => s.done).length);
const visible = computed(() => !dismissed.value && steps.value.length > 0 && done.value < steps.value.length);

async function load() {
  if (dismissed.value) return;
  const r = await api.get<{ steps: Step[] }>('/onboarding', { storeId: session.storeId || undefined }).catch(() => null);
  if (r) steps.value = r.steps;
}
onMounted(load);
watch(() => [session.storeId, route.path], load);
function go(s: Step) {
  open.value = false;
  router.push(s.path);
}
function openWizard() {
  open.value = false;
  window.dispatchEvent(new Event('chd:wizard'));
}
function dismiss() {
  dismissed.value = true;
  open.value = false;
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    /* private mode */
  }
}
</script>

<template>
  <el-popover v-if="visible" v-model:visible="open" trigger="click" placement="right-end" :width="340">
    <template #reference>
      <button class="rail-item gs" :title="t('Getting started')" :aria-label="t('Getting started')">
        <el-icon :size="18"><Flag /></el-icon>
        <span>{{ done }}/{{ steps.length }}</span>
      </button>
    </template>
    <div class="head">
      <b>{{ t('Getting started') }}</b>
      <el-progress :percentage="Math.round((done / steps.length) * 100)" :stroke-width="6" :show-text="false" style="margin: 8px 0" />
    </div>
    <div v-for="s in steps" :key="s.key" class="step" :class="{ done: s.done }" role="button" tabindex="0" @click="go(s)" @keydown.enter="go(s)">
      <span class="tick">{{ s.done ? '✓' : '' }}</span>
      <div>
        <div class="name">{{ t(TEXT[s.key]?.[0] ?? s.key) }}</div>
        <div class="desc">{{ t(TEXT[s.key]?.[1] ?? '') }}</div>
      </div>
    </div>
    <div style="text-align: right; margin-top: 6px">
      <el-button text size="small" @click="openWizard">{{ t('Open setup wizard') }}</el-button>
      <el-button text size="small" @click="dismiss">{{ t('Hide this checklist') }}</el-button>
    </div>
  </el-popover>
</template>

<style scoped>
.gs span { font-size: 10px; }
.step { display: flex; gap: 10px; padding: 7px 4px; border-radius: 6px; cursor: pointer; }
.step:hover, .step:focus-visible { background: var(--ch-surface-2); outline: none; }
.tick { width: 18px; height: 18px; border-radius: 50%; border: 1.5px solid var(--ch-border); flex: none; font-size: 11px; display: flex; align-items: center; justify-content: center; margin-top: 1px; }
.step.done .tick { background: #22c55e; border-color: #22c55e; color: #fff; }
.step.done .name { color: var(--ch-muted); text-decoration: line-through; }
.name { font-size: 13px; font-weight: 500; }
.desc { font-size: 12px; color: var(--ch-muted); }
</style>
