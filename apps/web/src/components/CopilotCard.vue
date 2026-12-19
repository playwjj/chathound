<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { MagicStick, Refresh } from '@element-plus/icons-vue';
import { api } from '../api';
import { t } from '../i18n';
import { dateTime } from '../format';

interface Alert { kind: string; severity: 'warning' | 'info'; orderNumber?: string; trackingNumber?: string; data: Record<string, string | number | null> }
interface Suggestions {
  alerts: Alert[];
  macros: Array<{ id: string; name: string; preview: string }>;
  articles: Array<{ id: string; title: string; excerpt: string; url: string | null }>;
}

/** "Next step": rule-based hints for the open conversation. Suggestions only; the agent decides. */
const props = defineProps<{ conversationId: string; lastMessageAt?: string }>();
const emit = defineEmits<{ insertMacro: [id: string]; insertText: [text: string] }>();
const s = ref<Suggestions | null>(null);
const loading = ref(false);

async function load() {
  loading.value = true;
  try {
    s.value = await api.get<Suggestions>(`/conversations/${props.conversationId}/copilot`);
  } catch {
    s.value = null;
  } finally {
    loading.value = false;
  }
}
onMounted(load);
watch(() => [props.conversationId, props.lastMessageAt], load);

function alertText(a: Alert) {
  const d = a.data;
  const vars: Record<string, string | number> = {
    order: a.orderNumber ?? '',
    tracking: a.trackingNumber ?? '',
    days: d.days ?? '',
    minutes: d.minutes ?? '',
    count: d.count ?? '',
    rating: d.rating ?? '',
    date: d.date ? dateTime(String(d.date)) : '',
    place: d.location ? ` (${d.location})` : '',
    state: d.state ? t(`shipment.${d.state}`) : '',
  };
  return t(`copilot.${a.kind}`, vars);
}
const empty = () => !!s.value && !s.value.alerts.length && !s.value.macros.length && !s.value.articles.length;
</script>

<template>
  <div v-if="s && !empty()" class="copilot">
    <div class="head">
      <el-icon><MagicStick /></el-icon>
      <b class="grow">{{ t('Next step') }}</b>
      <el-button :icon="Refresh" text size="small" :loading="loading" :aria-label="t('Refresh')" @click="load" />
    </div>
    <div v-for="(a, i) in s.alerts" :key="'a' + i" class="alert" :class="a.severity">{{ alertText(a) }}</div>
    <template v-if="s.macros.length">
      <div class="label">{{ t('Suggested replies') }}</div>
      <button v-for="m in s.macros" :key="m.id" type="button" class="sug" :title="m.preview" @click="emit('insertMacro', m.id)">
        <span class="nm">{{ m.name }}</span><span class="muted small">{{ m.preview }}</span>
      </button>
    </template>
    <template v-if="s.articles.length">
      <div class="label">{{ t('Related articles') }}</div>
      <div v-for="a in s.articles" :key="a.id" class="art">
        <div class="grow">
          <div class="nm">{{ a.title }}</div>
          <div class="muted small">{{ a.excerpt }}</div>
        </div>
        <el-button v-if="a.url" size="small" text @click="emit('insertText', a.url)">{{ t('Insert link') }}</el-button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.copilot { border: 1px solid var(--ch-border); border-radius: 10px; padding: 10px 12px; margin: 10px 0; background: var(--ch-surface-2); display: flex; flex-direction: column; gap: 6px; }
.head { display: flex; align-items: center; gap: 6px; }
.alert { font-size: 13px; padding: 6px 8px; border-radius: 6px; line-height: 1.4; }
.alert.warning { background: var(--el-color-warning-light-9); color: var(--el-color-warning-dark-2); }
.alert.info { background: var(--el-color-info-light-9); }
.label { font-size: 12px; color: var(--el-text-color-secondary); margin-top: 4px; }
.sug { all: unset; cursor: pointer; display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--ch-border); background: var(--ch-surface); }
.sug:hover, .sug:focus-visible { border-color: var(--el-color-primary); }
.sug .small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nm { font-size: 13px; font-weight: 500; }
.art { display: flex; gap: 6px; align-items: flex-start; }
.grow { flex: 1; min-width: 0; }
</style>
