<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api, errorText } from '../api';
import { session } from '../session';
import { t } from '../i18n';

/**
 * First-run setup wizard: shop → email → AI → knowledge. Every step can be
 * skipped or revisited; finishing (or "don't show again") stores a marker on
 * the server so it never auto-opens again. It can be reopened any time from
 * the Getting started checklist.
 */
const router = useRouter();
const open = ref(false);
const step = ref(0);
const skipped = ref<string[]>([]);
const status = ref<any>(null);
const busy = ref(false);

const KEYS = ['commerce', 'email', 'ai', 'knowledge'] as const;
const doneMap = computed<Record<string, boolean>>(() => {
  const byKey = Object.fromEntries((status.value?.steps ?? []).map((s: any) => [s.key, s.done]));
  return { commerce: !!byKey.commerce, email: !!status.value?.emailChannel, ai: !!byKey.ai, knowledge: !!byKey.knowledge };
});
const allDone = computed(() => KEYS.every((k) => doneMap.value[k]));

async function load() {
  if (!session.storeId) return null;
  status.value = await api.get('/onboarding', { storeId: session.storeId }).catch(() => null);
  return status.value;
}
async function maybeAutoOpen() {
  const s = await load();
  if (s && !s.wizard?.completed && !allDone.value) {
    step.value = Math.max(0, KEYS.findIndex((k) => !doneMap.value[k]));
    open.value = true;
  }
}
function reopen() {
  void load().then(() => {
    step.value = 0;
    skipped.value = [];
    open.value = true;
  });
}
onMounted(() => {
  void maybeAutoOpen();
  window.addEventListener('chd:wizard', reopen);
});
onBeforeUnmount(() => window.removeEventListener('chd:wizard', reopen));

function go(path: string) {
  open.value = false;
  router.push(path);
}
function skip() {
  const key = KEYS[step.value]!;
  if (!doneMap.value[key] && !skipped.value.includes(key)) skipped.value.push(key);
  next();
}
function next() {
  if (step.value < KEYS.length - 1) step.value++;
  else void finish();
}
async function finish() {
  busy.value = true;
  try {
    await api.post('/onboarding/wizard-complete', { skipped: skipped.value });
    open.value = false;
    ElMessage.success(t('Setup saved. You can reopen the wizard from Getting started.'));
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    busy.value = false;
  }
}

// --- AI step: provider preset + key, saved in place ---
const presets = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' },
  { id: 'qwen', label: 'Qwen (DashScope)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { id: 'workers-ai', label: 'Cloudflare Workers AI', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/<account-id>/ai/v1', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' },
  { id: 'ollama', label: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', model: 'llama3.1' },
];
const ai = reactive({ baseUrl: presets[0]!.baseUrl, model: presets[0]!.model, apiKey: '' });
const aiTesting = ref(false);
function applyPreset(id: string) {
  const p = presets.find((x) => x.id === id);
  if (p) Object.assign(ai, { baseUrl: p.baseUrl, model: p.model });
}
async function saveAi(test: boolean) {
  busy.value = true;
  try {
    await api.patch(`/stores/${session.storeId}/ai-settings`, {
      enabled: true,
      main: { kind: 'openai', baseUrl: ai.baseUrl, model: ai.model, ...(ai.apiKey && { apiKey: ai.apiKey }) },
    });
    ElMessage.success(t('AI settings saved'));
    await load();
    if (test) {
      aiTesting.value = true;
      const r = await api.post(`/stores/${session.storeId}/ai-settings/test`, { which: 'main' });
      if (r.ok) ElMessage.success(t('{model} answered in {ms} ms', { model: r.model, ms: r.latencyMs }));
      else ElMessage.error(r.error);
    }
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    busy.value = false;
    aiTesting.value = false;
  }
}

// --- Knowledge step: paste one article ---
const kb = reactive({ title: '', body: '' });
async function saveKb() {
  if (!kb.title.trim() || !kb.body.trim()) return;
  busy.value = true;
  try {
    await api.post('/kb/articles', { storeId: session.storeId, title: kb.title.trim(), body: kb.body.trim(), isActive: true });
    ElMessage.success(t('Article added'));
    kb.title = '';
    kb.body = '';
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <el-dialog v-model="open" :title="t('Set up ChatHound')" width="640px" :close-on-click-modal="false">
    <el-steps :active="step" finish-status="success" align-center style="margin-bottom: 18px">
      <el-step :title="t('Connect your shop')" :status="doneMap.commerce ? 'success' : undefined" />
      <el-step :title="t('Connect email')" :status="doneMap.email ? 'success' : undefined" />
      <el-step :title="t('Set up AI')" :status="doneMap.ai ? 'success' : undefined" />
      <el-step :title="t('Knowledge base')" :status="doneMap.knowledge ? 'success' : undefined" />
    </el-steps>

    <div v-if="step === 0">
      <p>{{ t('Connect Shopify, WooCommerce or CatalogHound so orders and tracking show next to each conversation, and the AI can answer "where is my order?" from real data.') }}</p>
      <el-alert v-if="doneMap.commerce" type="success" :closable="false" :title="t('A shop is already connected.')" />
      <el-button type="primary" @click="go('/settings/commerce')">{{ t('Open shop connections') }}</el-button>
    </div>

    <div v-else-if="step === 1">
      <p>{{ t('Customers write to your support address. Forward that mailbox to ChatHound (Cloudflare Email Routing, Mailgun, a procmail script…) or let ChatHound fetch it by IMAP. Replies go out through your own SMTP server, so set SPF/DKIM/DMARC for your domain — the channel page has a one-click check.') }}</p>
      <el-alert v-if="doneMap.email" type="success" :closable="false" :title="t('An email channel already exists.')" />
      <el-button type="primary" @click="go('/settings/channels')">{{ t('Open channels') }}</el-button>
    </div>

    <div v-else-if="step === 2">
      <p>{{ t('Bring your own key. Pick a provider, paste the key, save — guardrails keep refunds and promises draft-only, always.') }}</p>
      <el-alert v-if="doneMap.ai" type="success" :closable="false" :title="t('AI is already configured for this store.')" style="margin-bottom: 10px" />
      <el-form label-position="top">
        <el-form-item :label="t('Provider preset')">
          <el-select :placeholder="t('Pick a provider to fill the URL and model')" style="width: 100%" @update:model-value="applyPreset">
            <el-option v-for="p in presets" :key="p.id" :label="p.label" :value="p.id" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('Base URL')"><el-input v-model="ai.baseUrl" /></el-form-item>
        <el-form-item :label="t('Model name')"><el-input v-model="ai.model" /></el-form-item>
        <el-form-item :label="t('API key')"><el-input v-model="ai.apiKey" type="password" show-password :placeholder="t('Stored encrypted, never shown again')" /></el-form-item>
      </el-form>
      <div class="row">
        <el-button type="primary" :loading="busy" @click="saveAi(false)">{{ t('Save') }}</el-button>
        <el-button :loading="aiTesting" @click="saveAi(true)">{{ t('Save and test connection') }}</el-button>
        <el-button text @click="go('/settings/ai')">{{ t('More AI settings') }}</el-button>
      </div>
    </div>

    <div v-else>
      <p>{{ t('Paste your shipping, returns and sizing policies. The AI and your agents answer from these articles; you can add more any time, or import from files and URLs in the knowledge base.') }}</p>
      <el-alert v-if="doneMap.knowledge" type="success" :closable="false" :title="t('The knowledge base already has articles.')" style="margin-bottom: 10px" />
      <el-form label-position="top">
        <el-form-item :label="t('Title')"><el-input v-model="kb.title" :placeholder="t('e.g. Shipping and delivery')" /></el-form-item>
        <el-form-item :label="t('Content')"><el-input v-model="kb.body" type="textarea" :rows="6" /></el-form-item>
      </el-form>
      <div class="row">
        <el-button type="primary" :loading="busy" :disabled="!kb.title.trim() || !kb.body.trim()" @click="saveKb">{{ t('Add article') }}</el-button>
        <el-button text @click="go('/knowledge')">{{ t('Open knowledge base') }}</el-button>
      </div>
    </div>

    <template #footer>
      <div class="row">
        <el-button text @click="finish">{{ t("Don't show again") }}</el-button>
        <span class="grow" />
        <el-button v-if="step > 0" @click="step--">{{ t('Back') }}</el-button>
        <el-button @click="skip">{{ step === KEYS.length - 1 ? t('Skip and finish') : t('Skip this step') }}</el-button>
        <el-button type="primary" :loading="busy" @click="next">{{ step === KEYS.length - 1 ? t('Finish') : t('Next') }}</el-button>
      </div>
    </template>
  </el-dialog>
</template>
</template:parameter>
</atem:invoke>
</atem:function_calls>