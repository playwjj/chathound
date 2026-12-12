<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api, errorText } from '../../api';
import { session } from '../../session';
import { t } from '../../i18n';

type Ep = { kind: 'openai' | 'anthropic'; baseUrl: string; apiKey: string; model: string; inputPrice: number; outputPrice: number; masked: string | null; on: boolean };
const view = ref<any>(null);
const eps = reactive<Record<'main' | 'fast' | 'embedding', Ep>>({
  main: blank(),
  fast: blank(),
  embedding: blank(),
});
const form = reactive({ monthlyBudget: 0, enabled: false, autoReply: false, disabledIntents: [] as string[], drafts: true, shareOrderData: true, minConfidence: 0.75, styleGuide: '' });
const testing = ref('');

/** Claude models with list prices (USD per 1M tokens), offered when the Claude API is picked. */
const claudeModels = [
  { id: 'claude-opus-5-5', input: 4, output: 20 },
  { id: 'claude-sonnet-5-5', input: 2, output: 10 },
  { id: 'claude-haiku-5-5', input: 0.1, output: 0.5 },
];
function setKind(k: 'main' | 'fast' | 'embedding', kind: 'openai' | 'anthropic') {
  const e = eps[k];
  e.kind = kind;
  if (kind === 'anthropic') {
    e.baseUrl = 'https://api.anthropic.com';
    pickClaude(k, k === 'fast' ? 'claude-haiku-5-5' : 'claude-opus-5-5');
  } else {
    e.baseUrl = 'https://api.openai.com/v1';
    e.model = '';
  }
}
/** Provider presets for OpenAI-compatible endpoints: pick one, paste the key, done. */
const presets: Array<{ id: string; label: string; baseUrl: string; models: Record<'main' | 'fast' | 'embedding', string> }> = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: { main: 'gpt-4o-mini', fast: 'gpt-4o-mini', embedding: 'text-embedding-3-small' } },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', models: { main: 'deepseek-chat', fast: 'deepseek-chat', embedding: '' } },
  { id: 'qwen', label: 'Qwen (DashScope)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: { main: 'qwen-plus', fast: 'qwen-turbo', embedding: 'text-embedding-v3' } },
  { id: 'workers-ai', label: 'Cloudflare Workers AI', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/<account-id>/ai/v1', models: { main: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', fast: '@cf/meta/llama-3.1-8b-instruct', embedding: '@cf/baai/bge-m3' } },
  { id: 'ollama', label: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', models: { main: 'llama3.1', fast: 'llama3.2', embedding: 'nomic-embed-text' } },
];
function applyPreset(k: 'main' | 'fast' | 'embedding', id: string) {
  const p = presets.find((x) => x.id === id);
  if (!p) return;
  eps[k].kind = 'openai';
  eps[k].baseUrl = p.baseUrl;
  if (p.models[k]) eps[k].model = p.models[k];
}
function pickClaude(k: 'main' | 'fast' | 'embedding', id: string) {
  const m = claudeModels.find((x) => x.id === id);
  eps[k].model = id;
  if (m) Object.assign(eps[k], { inputPrice: m.input, outputPrice: m.output });
}

function blank(): Ep {
  return { kind: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: '', model: '', inputPrice: 0, outputPrice: 0, masked: null, on: false };
}

async function load() {
  view.value = await api.get(`/stores/${session.storeId}/ai-settings`);
  for (const k of ['main', 'fast', 'embedding'] as const) {
    const v = view.value[k];
    Object.assign(eps[k], v ? { kind: v.kind ?? 'openai', baseUrl: v.baseUrl, model: v.model, inputPrice: v.inputPrice, outputPrice: v.outputPrice, masked: v.apiKey, apiKey: '', on: true } : { ...blank(), on: false });
  }
  Object.assign(form, {
    enabled: view.value.enabled,
    autoReply: view.value.autoReply,
    disabledIntents: view.value.disabledIntents,
    drafts: view.value.drafts,
    shareOrderData: view.value.shareOrderData,
    minConfidence: view.value.minConfidence,
    styleGuide: view.value.styleGuide,
    monthlyBudget: view.value.monthlyBudget,
  });
}
onMounted(load);

function epBody(k: 'main' | 'fast' | 'embedding') {
  const e = eps[k];
  if (!e.on) return null;
  return { kind: e.kind, baseUrl: e.baseUrl, model: e.model, inputPrice: Number(e.inputPrice) || 0, outputPrice: Number(e.outputPrice) || 0, ...(e.apiKey && { apiKey: e.apiKey }) };
}
async function save() {
  try {
    await api.patch(`/stores/${session.storeId}/ai-settings`, { ...form, main: epBody('main'), fast: epBody('fast'), embedding: epBody('embedding') });
    ElMessage.success(t('Saved'));
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function test(which: string) {
  testing.value = which;
  try {
    const r = await api.post(`/stores/${session.storeId}/ai-settings/test`, { which });
    if (r.ok) ElMessage.success(t('{model} answered in {ms} ms', { model: r.model, ms: r.latencyMs }));
    else ElMessage.error(r.error);
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    testing.value = '';
  }
}
function toggleIntent(i: string, on: boolean) {
  form.disabledIntents = on ? form.disabledIntents.filter((x) => x !== i) : [...form.disabledIntents, i];
}
const labels: Record<string, string> = { main: 'Main model (replies)', fast: 'Fast model (classification, translation)', embedding: 'Embedding model (knowledge base)' };
</script>

<template>
  <div v-if="view" style="max-width: 820px">
    <h1>{{ t('AI') }}</h1>
    <p class="muted">{{ t('Bring your own key: the Claude API, or any OpenAI-compatible endpoint (OpenAI, gateways, Workers AI, local Ollama). Keys are encrypted and never shown again.') }}</p>

    <div v-for="k in (['main', 'fast', 'embedding'] as const)" :key="k" class="card block">
      <div class="row">
        <b class="grow">{{ t(labels[k]!) }}</b>
        <el-switch v-if="k !== 'main'" v-model="eps[k].on" :active-text="k === 'fast' ? t('Separate') : t('On')" />
        <el-button v-if="eps[k].on && eps[k].masked !== null" size="small" :loading="testing === k" @click="test(k)">{{ t('Test connection') }}</el-button>
      </div>
      <p v-if="k === 'fast' && !eps.fast.on" class="muted small">{{ t('Uses the main model.') }}</p>
      <p v-if="k === 'embedding' && !eps.embedding.on" class="muted small">{{ t('Without embeddings the knowledge base uses keyword search.') }}</p>
      <el-radio-group v-if="k !== 'embedding' && (k === 'main' || eps[k].on)" :model-value="eps[k].kind" size="small" class="kind" @update:model-value="(v: unknown) => setKind(k, v as 'openai' | 'anthropic')">
        <el-radio-button value="anthropic">{{ t('Claude API') }}</el-radio-button>
        <el-radio-button value="openai">{{ t('OpenAI-compatible') }}</el-radio-button>
      </el-radio-group>
      <p v-if="k === 'embedding' && eps.embedding.on" class="muted small">{{ t('Claude has no embeddings API: use an OpenAI-compatible embedding model here.') }}</p>
      <div v-if="(k === 'main' || eps[k].on) && eps[k].kind === 'openai'" class="row preset">
        <span class="muted small">{{ t('Provider preset') }}</span>
        <el-select :placeholder="t('Pick a provider to fill the URL and model')" style="width: 320px" @update:model-value="(v: string) => applyPreset(k, v)">
          <el-option v-for="p in presets" :key="p.id" :label="p.label" :value="p.id" :disabled="k === 'embedding' && !p.models.embedding" />
        </el-select>
        <span class="muted small">{{ t('Then paste your API key below.') }}</span>
      </div>
      <div v-if="k === 'main' || eps[k].on" class="grid">
        <el-input v-model="eps[k].baseUrl" :placeholder="t('Base URL')" />
        <el-select v-if="eps[k].kind === 'anthropic'" :model-value="eps[k].model" filterable allow-create @update:model-value="(v: string) => pickClaude(k, v)">
          <el-option v-for="m in claudeModels" :key="m.id" :label="m.id" :value="m.id" />
        </el-select>
        <el-input v-else v-model="eps[k].model" :placeholder="t('Model name')" />
        <el-input v-model="eps[k].apiKey" type="password" show-password :placeholder="eps[k].masked ?? t('API key (empty for local models)')" />
        <div class="row">
          <el-input v-model="eps[k].inputPrice" :placeholder="t('$/1M input')"><template #prepend>{{ t('In') }}</template></el-input>
          <el-input v-model="eps[k].outputPrice" :placeholder="t('$/1M output')"><template #prepend>{{ t('Out') }}</template></el-input>
        </div>
      </div>
    </div>

    <div class="card block">
      <el-checkbox v-model="form.enabled" :disabled="!eps.main.model">{{ t('Enable AI for this store') }}</el-checkbox>
      <el-checkbox v-model="form.drafts">{{ t('Write drafts for agents') }}</el-checkbox>
      <el-checkbox v-model="form.shareOrderData">{{ t('Send order data to the model (off: order questions go to humans)') }}</el-checkbox>
    </div>

    <div class="card block">
      <h3>{{ t('Guardrails') }}</h3>
      <table class="tiers">
        <tr><td><span class="pill a">A</span></td><td>{{ t('Order status, tracking, shipping/return policy, store info: the AI answers from real data; if it cannot verify, a human takes over.') }}</td></tr>
        <tr><td><span class="pill b">B</span></td><td>{{ t('Product questions, sizing, general: the AI drafts, an agent sends.') }}</td></tr>
        <tr><td><span class="pill c">C</span></td><td>{{ t('Refunds, discounts, compensation, complaints, promises: draft only. Sending always needs a person — this cannot be changed.') }}</td></tr>
      </table>
      <el-checkbox v-model="form.autoReply">{{ t('Let the AI send tier A answers automatically') }}</el-checkbox>
      <div v-if="form.autoReply" class="intents">
        <el-checkbox v-for="i in view.tierAIntents" :key="i" :model-value="!form.disabledIntents.includes(i)" @update:model-value="toggleIntent(i, !!$event)">{{ t(`intent.${i}`) }}</el-checkbox>
      </div>
      <div class="row" style="margin-top: 10px">
        <span>{{ t('Minimum classification confidence') }}</span>
        <el-slider v-model="form.minConfidence" :min="0.75" :max="1" :step="0.01" style="width: 240px" />
        <span>{{ Math.round(form.minConfidence * 100) }}%</span>
      </div>
      <p class="muted small">{{ t('The A-tier list is fixed by ChatHound; you can only switch items off or make it stricter.') }}</p>
    </div>

    <div class="card block">
      <h3>{{ t('Monthly budget') }}</h3>
      <div class="row">
        <el-input-number v-model="form.monthlyBudget" :min="0" :step="10" :precision="2" />
        <span class="muted">USD · {{ t('0 = no limit') }}</span>
        <span class="grow" />
        <span>{{ t('Spent this month') }}: <b>${{ Number(view.spentThisMonth ?? 0).toFixed(2) }}</b></span>
      </div>
      <el-progress v-if="form.monthlyBudget > 0" :percentage="Math.min(100, Math.round(((view.spentThisMonth ?? 0) / form.monthlyBudget) * 100))" :status="(view.spentThisMonth ?? 0) >= form.monthlyBudget ? 'exception' : (view.spentThisMonth ?? 0) >= form.monthlyBudget * 0.8 ? 'warning' : undefined" />
      <p class="muted small">{{ t('At 80% administrators are warned. At 100% AI pauses until next month: conversations go to agents, nothing else changes.') }}</p>
    </div>
    <div class="card block">
      <h3>{{ t('Style guide') }}</h3>
      <el-input v-model="form.styleGuide" type="textarea" :rows="4" :placeholder="t('Tone and wording, e.g. friendly, use the customer\'s first name, sign as \'The Hound team\'.')" />
    </div>
    <el-button type="primary" @click="save">{{ t('Save') }}</el-button>
  </div>
</template>

<style scoped>
.block { margin-bottom: 14px; display: flex; flex-direction: column; gap: 8px; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
h3 { margin: 0 0 4px; font-size: 15px; }
.tiers td { padding: 4px 8px 4px 0; vertical-align: top; font-size: 13px; }
.intents { display: flex; flex-wrap: wrap; gap: 4px 12px; padding-left: 24px; }
@media (max-width: 700px) { .grid { grid-template-columns: 1fr; } }
.kind { margin: 6px 0 10px; }
</style>
