<script setup lang="ts">
import { ref, watch } from 'vue';
import { api } from '../api';
import { t } from '../i18n';
import { dateTime, usd } from '../format';

const props = defineProps<{ id: string | null }>();
const emit = defineEmits<{ close: [] }>();
const run = ref<any>(null);

watch(
  () => props.id,
  async (id) => {
    run.value = id ? await api.get(`/ai-runs/${id}`) : null;
  },
  { immediate: true },
);
</script>

<template>
  <el-drawer :model-value="!!id" :title="t('AI run')" size="520px" @close="emit('close')">
    <div v-if="run" class="run">
      <div class="grid">
        <span>{{ t('Model') }}</span><span>{{ run.model }}</span>
        <span>{{ t('Purpose') }}</span><span>{{ run.purpose }}</span>
        <span>{{ t('Outcome') }}</span><span><el-tag size="small">{{ t(`disposition.${run.disposition}`) }}</el-tag></span>
        <span>{{ t('Intent') }}</span><span>{{ run.intent ? t(`intent.${run.intent}`) : '—' }} <span v-if="run.tier" class="pill" :class="run.tier.toLowerCase()">{{ run.tier }}</span> <span v-if="run.confidence !== null" class="muted">{{ Math.round(run.confidence * 100) }}%</span></span>
        <span>{{ t('Tokens') }}</span><span>{{ run.promptTokens }} + {{ run.completionTokens }}</span>
        <span>{{ t('Cost') }}</span><span>{{ usd(run.cost) }}</span>
        <span>{{ t('Latency') }}</span><span>{{ run.latencyMs }} ms</span>
        <span>{{ t('Time') }}</span><span>{{ dateTime(run.createdAt) }}</span>
      </div>
      <el-alert v-if="run.error" :title="run.error" type="warning" :closable="false" style="margin: 12px 0" />
      <h4>{{ t('Tool calls') }}</h4>
      <div v-if="!run.toolCalls.length" class="muted small">{{ t('None') }}</div>
      <div v-for="(c, i) in run.toolCalls" :key="i" class="tool">
        <b>{{ c.name }}</b> <code>{{ JSON.stringify(c.args) }}</code>
        <div class="small">{{ t('Sources') }}: {{ c.sources.join(', ') || '—' }} <span v-if="c.error" class="err">({{ c.error }})</span></div>
      </div>
      <h4>{{ t('Citations') }}</h4>
      <div class="small">{{ run.citations.join(', ') || '—' }}</div>
      <h4>{{ t('Context') }}</h4>
      <pre class="code">{{ JSON.stringify(run.context, null, 2) }}</pre>
      <h4>{{ t('Output') }}</h4>
      <pre class="wrap code">{{ run.output }}</pre>
    </div>
  </el-drawer>
</template>

<style scoped>
.grid { display: grid; grid-template-columns: 110px 1fr; gap: 6px 12px; font-size: 13px; }
.grid > span:nth-child(odd) { color: var(--ch-muted); }
h4 { margin: 16px 0 6px; }
.tool { border: 1px solid var(--ch-border); border-radius: 6px; padding: 6px 8px; margin-bottom: 6px; font-size: 13px; }
code, .code { font-family: ui-monospace, Menlo, monospace; font-size: 12px; }
.code { background: var(--ch-surface-2); padding: 8px; border-radius: 6px; overflow: auto; white-space: pre-wrap; }
.err { color: #e5484d; }
</style>
