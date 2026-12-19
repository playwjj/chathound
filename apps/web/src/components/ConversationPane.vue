<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { ArrowLeft, MagicStick, Paperclip, Promotion, Document, Check } from '@element-plus/icons-vue';
import { api, errorText } from '../api';
import { useRouter } from 'vue-router';
import { can, session } from '../session';
import { t, locale } from '../i18n';
import { dateTime, timeAgo, initials, hue } from '../format';
import ContactPanel from './ContactPanel.vue';
import AiRunDrawer from './AiRunDrawer.vue';

const props = defineProps<{ id: string; live: number }>();
const router = useRouter();
const emit = defineEmits<{ changed: []; back: [] }>();

interface Message {
  id: string;
  kind: 'message' | 'note' | 'ai_draft' | 'event';
  direction: string;
  senderType: string;
  senderName: string | null;
  text: string;
  html: string | null;
  status: string | null;
  error: string | null;
  aiRunId: string | null;
  originalText: string | null;
  attachments: Array<{ id: string; filename: string; contentType: string; size: number; url: string }>;
  createdAt: string;
}

const conv = ref<any>(null);
const messages = ref<Message[]>([]);
const agents = ref<Array<{ id: string; displayName: string }>>([]);
const teams = ref<Array<{ id: string; name: string }>>([]);
const macros = ref<Array<{ id: string; name: string; body: string }>>([]);
const timeline = ref<HTMLElement | null>(null);

const mode = ref<'reply' | 'note'>('reply');
const text = ref('');
const sending = ref(false);
const pendingAttachments = ref<Array<{ id: string; filename: string }>>([]);
const drafting = ref(false);
const draftInstruction = ref('');
const editingDraft = ref<string | null>(null);
const draftText = ref('');
const translations = ref<Record<string, string>>({});
const summary = ref('');
const runId = ref<string | null>(null);
const rewriting = ref(false);
const mergeOpen = ref(false);
const mergeCandidates = ref<any[]>([]);
async function openMerge() {
  const r = await api.get('/conversations', { customerId: conv.value.customer.id, pageSize: 50 });
  mergeCandidates.value = r.data.filter((x: any) => x.id !== props.id);
  mergeOpen.value = true;
}
async function mergeInto(targetId: string) {
  try {
    await api.post(`/conversations/${targetId}/merge`, { sourceId: props.id });
    mergeOpen.value = false;
    emit('changed');
    router.push(`/inbox/${targetId}`);
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
const beforeRewrite = ref<string | null>(null);
// Reply translated into the customer's language: what the agent wrote is kept and sent along.
const beforeTranslate = ref<string | null>(null);
const translating = ref(false);
const showOriginal = ref<Record<string, boolean>>({});
async function translateReply() {
  if (!text.value.trim()) return;
  translating.value = true;
  try {
    const r = await api.post<{ text: string }>(`/conversations/${props.id}/translate-reply`, { text: text.value });
    beforeTranslate.value = beforeTranslate.value ?? text.value;
    text.value = r.text;
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    translating.value = false;
  }
}
function undoTranslate() {
  if (beforeTranslate.value !== null) text.value = beforeTranslate.value;
  beforeTranslate.value = null;
}
const showHtml = ref<Record<string, boolean>>({});

const pendingDraft = computed(() => [...messages.value].reverse().find((m) => m.kind === 'ai_draft' && m.status === 'pending') ?? null);
const visible = computed(() => messages.value.filter((m) => m.kind !== 'ai_draft' || m.status === 'pending' || m.status === 'sent'));

async function load(scroll = true) {
  const [c, m] = await Promise.all([api.get(`/conversations/${props.id}`), api.get<Message[]>(`/conversations/${props.id}/messages`)]);
  conv.value = c;
  messages.value = m;
  if (scroll) await scrollDown();
}
async function scrollDown() {
  await nextTick();
  if (timeline.value) timeline.value.scrollTop = timeline.value.scrollHeight;
}

function onCompose(e: Event) {
  mode.value = (e as CustomEvent<'reply' | 'note'>).detail;
  void nextTick(() => (document.querySelector('.composer textarea') as HTMLTextAreaElement | null)?.focus());
}
onMounted(() => window.addEventListener('chd:compose', onCompose));
onBeforeUnmount(() => window.removeEventListener('chd:compose', onCompose));
onMounted(async () => {
  await load();
  agents.value = await api.get('/users/directory');
  teams.value = await api.get<Array<{ id: string; name: string }>>('/teams').catch(() => []);
  macros.value = await api.get('/macros', { storeId: session.storeId });
});
watch(() => props.live, () => load(true));
// Opening a conversation reads its notifications.
watch(
  () => props.id,
  async (id) => {
    if (!id) return;
    const r = await api.post<{ unread: number }>('/notifications/read-all', { conversationId: id }).catch(() => null);
    if (r) window.dispatchEvent(new Event('chd:notify'));
  },
  { immediate: true },
);

async function patch(body: Record<string, unknown>) {
  try {
    conv.value = await api.patch(`/conversations/${props.id}`, body);
    emit('changed');
    await load(false);
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}

async function send(status?: string) {
  if (!text.value.trim()) return;
  sending.value = true;
  try {
    if (mode.value === 'note') {
      const mentions = agents.value.filter((a) => text.value.includes(`@${a.displayName}`)).map((a) => a.id);
      await api.post(`/conversations/${props.id}/notes`, { text: text.value, mentions });
    } else {
      await api.post(`/conversations/${props.id}/reply`, {
        text: text.value,
        attachmentIds: pendingAttachments.value.map((a) => a.id),
        ...(status && { status }),
        ...(beforeTranslate.value && { originalText: beforeTranslate.value }),
      });
    }
    text.value = '';
    beforeRewrite.value = null;
    beforeTranslate.value = null;
    pendingAttachments.value = [];
    emit('changed');
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    sending.value = false;
  }
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    void send();
  }
}

// "/" opens canned responses (macros), like Chatwoot.
const macroQuery = computed(() => {
  const m = /(^|\s)\/([\w一-鿿-]*)$/.exec(text.value);
  return m ? m[2]!.toLowerCase() : null;
});
const macroMatches = computed(() => (macroQuery.value === null ? [] : macros.value.filter((m) => m.name.toLowerCase().includes(macroQuery.value!)).slice(0, 6)));
async function useMacro(id: string) {
  try {
    const r = await api.post<{ text: string; tags: string[] }>(`/conversations/${props.id}/render-macro`, { macroId: id });
    text.value = text.value.replace(/(^|\s)\/[\w一-鿿-]*$/, '$1') + r.text;
    if (r.tags.length) await patch({ tags: [...new Set([...(conv.value.tags ?? []), ...r.tags])] });
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}

/** From the copilot card: append to the reply box. */
function insertText(s: string) {
  text.value = text.value && !/\s$/.test(text.value) ? `${text.value} ${s}` : text.value + s;
}

async function upload(e: Event) {
  const input = e.target as HTMLInputElement;
  for (const file of Array.from(input.files ?? [])) {
    const form = new FormData();
    form.append('file', file);
    try {
      const a = await api.post<{ id: string; filename: string }>(`/attachments?storeId=${conv.value.storeId}`, form);
      pendingAttachments.value.push(a);
    } catch (err) {
      ElMessage.error(errorText(err));
    }
  }
  input.value = '';
}

async function requestDraft() {
  drafting.value = true;
  try {
    const r = await api.post<{ handoff: boolean; handoffReason: string | null }>(`/conversations/${props.id}/ai-draft`, { instruction: draftInstruction.value || undefined });
    draftInstruction.value = '';
    if (r.handoff) ElMessage.warning(t('AI is not sure: {reason}', { reason: r.handoffReason ?? '' }));
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    drafting.value = false;
  }
}
async function sendDraft(d: Message) {
  try {
    await api.post(`/conversations/${props.id}/drafts/${d.id}/send`, editingDraft.value === d.id ? { text: draftText.value } : {});
    editingDraft.value = null;
    emit('changed');
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function discardDraft(d: Message) {
  await api.post(`/conversations/${props.id}/drafts/${d.id}/discard`);
  await load(false);
}
function editDraft(d: Message) {
  editingDraft.value = d.id;
  draftText.value = d.text;
}
async function translate(m: Message) {
  try {
    const r = await api.post<{ text: string }>(`/conversations/${props.id}/translate`, { text: m.text, target: locale.value === 'zh-CN' ? 'Simplified Chinese' : 'English' });
    translations.value[m.id] = r.text;
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function rewrite(style: string) {
  if (!text.value.trim()) return;
  rewriting.value = true;
  try {
    const r = await api.post<{ text: string }>(`/conversations/${props.id}/rewrite`, { text: text.value, style });
    beforeRewrite.value = text.value;
    text.value = r.text;
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    rewriting.value = false;
  }
}
function undoRewrite() {
  if (beforeRewrite.value !== null) text.value = beforeRewrite.value;
  beforeRewrite.value = null;
}
async function summarize() {
  try {
    summary.value = (await api.post<{ summary: string }>(`/conversations/${props.id}/summarize`)).summary;
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function saveToKb(m: Message) {
  try {
    await api.post('/kb/save-reply', { messageId: m.id });
    ElMessage.success(t('Saved to knowledge base'));
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}

const senderLabel = (m: Message) =>
  m.senderType === 'ai_auto' ? t('AI (auto-reply)') : m.senderType === 'ai_assisted' ? `${m.senderName ?? ''} · ${t('AI-assisted')}` : m.senderType === 'system' ? t('Automation') : (m.senderName ?? '');
const statusOptions = ['open', 'pending', 'snoozed', 'resolved'];
const snoozeUntil = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();
const sandboxDoc = (html: string) => `<base target="_blank"><style>body{font-family:sans-serif;font-size:14px;margin:8px;color:#222;background:#fff}img{max-width:100%}</style>${html}`;
</script>

<template>
  <div v-if="conv" class="conv-wrap">
    <div class="center">
      <header class="head">
        <el-button class="back" :icon="ArrowLeft" text @click="emit('back')" />
        <div class="avatar" :style="{ background: hue(conv.customer.email ?? conv.customer.id) }">{{ initials(conv.customer.name ?? conv.customer.email) }}</div>
        <div class="grow">
          <div class="title ellipsis">{{ conv.customer.name || conv.customer.email || t('Visitor') }} <span class="muted">#{{ conv.number }}</span></div>
          <div class="muted small ellipsis">{{ conv.subject }} · {{ conv.channel.name }}<span v-if="conv.sla?.breached" class="sla-late"> · {{ t('SLA overdue') }}</span><span v-else-if="conv.sla?.dueAt"> · {{ t('Reply due') }} {{ dateTime(conv.sla.dueAt) }}</span></div>
        </div>
        <el-select v-if="can('inbox.manage') && teams.length" :model-value="conv.team?.id ?? ''" size="small" style="width: 130px" :placeholder="t('Team')" clearable @update:model-value="patch({ teamId: $event || null })">
          <el-option v-for="tm in teams" :key="tm.id" :label="tm.name" :value="tm.id" />
        </el-select>
        <el-select v-if="can('inbox.manage')" :model-value="conv.assignee?.id ?? ''" size="small" style="width: 150px" :placeholder="t('Assign')" clearable @update:model-value="patch({ assigneeId: $event || null })">
          <el-option v-for="a in agents" :key="a.id" :label="a.displayName" :value="a.id" />
        </el-select>
        <el-dropdown v-if="can('inbox.manage')" split-button size="small" :type="conv.status === 'resolved' ? 'default' : 'success'" @click="patch({ status: conv.status === 'resolved' ? 'open' : 'resolved' })" @command="(c: string) => (c === 'merge' ? openMerge() : c.startsWith('snooze:') ? patch({ status: 'snoozed', snoozedUntil: snoozeUntil(Number(c.slice(7))) }) : patch({ status: c }))">
          {{ conv.status === 'resolved' ? t('Reopen') : t('Resolve') }}
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-for="s in statusOptions" :key="s" :command="s" :disabled="conv.status === s">{{ t(`status.${s}`) }}</el-dropdown-item>
              <el-dropdown-item command="snooze:1" divided>{{ t('Snooze 1 hour') }}</el-dropdown-item>
              <el-dropdown-item command="snooze:24">{{ t('Snooze until tomorrow') }}</el-dropdown-item>
              <el-dropdown-item command="snooze:168">{{ t('Snooze 1 week') }}</el-dropdown-item>
              <el-dropdown-item command="merge" divided>{{ t('Merge into another conversation…') }}</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </header>

      <div ref="timeline" class="timeline">
        <div v-if="summary" class="summary card">
          <div class="row"><b class="grow">{{ t('Summary') }}</b><el-button text size="small" @click="summary = ''">×</el-button></div>
          <pre class="wrap">{{ summary }}</pre>
        </div>
        <template v-for="m in visible" :key="m.id">
          <div v-if="m.kind === 'event'" class="event">{{ m.text }} · {{ timeAgo(m.createdAt) }}</div>

          <div v-else-if="m.kind === 'ai_draft'" class="draft" :class="{ sent: m.status === 'sent' }">
            <div class="row">
              <el-icon><MagicStick /></el-icon>
              <b class="grow">{{ m.status === 'sent' ? t('AI draft (sent)') : t('AI draft') }}</b>
              <span v-if="conv.aiTier" class="pill" :class="conv.aiTier.toLowerCase()">{{ t('Tier') }} {{ conv.aiTier }}</span>
              <el-button v-if="m.aiRunId" text size="small" @click="runId = m.aiRunId">{{ t('Why?') }}</el-button>
            </div>
            <el-input v-if="editingDraft === m.id" v-model="draftText" type="textarea" :autosize="{ minRows: 3, maxRows: 14 }" />
            <pre v-else class="wrap">{{ m.text }}</pre>
            <div v-if="translations[m.id]" class="translation"><pre class="wrap">{{ translations[m.id] }}</pre></div>
            <div v-if="m.status === 'pending' && can('inbox.reply')" class="row actions">
              <el-button type="primary" size="small" :icon="Promotion" @click="sendDraft(m)">{{ editingDraft === m.id ? t('Send edited') : t('Send') }}</el-button>
              <el-button v-if="editingDraft !== m.id" size="small" @click="editDraft(m)">{{ t('Edit') }}</el-button>
              <el-button size="small" text @click="discardDraft(m)">{{ t('Discard') }}</el-button>
              <el-button size="small" text @click="translate(m)">{{ t('Translate') }}</el-button>
              <span v-if="conv.aiTier === 'C'" class="muted small">{{ t('Refunds, discounts and promises always need a human to send.') }}</span>
            </div>
          </div>

          <div v-else class="msg" :class="[m.direction, m.kind]">
            <div class="bubble">
              <div class="who small">
                {{ m.kind === 'note' ? `${t('Private note')} · ${m.senderName}` : m.direction === 'in' ? m.senderName || conv.customer.name || conv.customer.email : senderLabel(m) }}
              </div>
              <pre class="wrap">{{ m.text }}</pre>
              <div v-if="translations[m.id]" class="translation"><pre class="wrap">{{ translations[m.id] }}</pre></div>
              <div v-if="m.originalText && showOriginal[m.id]" class="translation"><pre class="wrap">{{ m.originalText }}</pre></div>
              <iframe v-if="m.html && showHtml[m.id]" class="html" sandbox="" :srcdoc="sandboxDoc(m.html)" />
              <div v-if="m.attachments.length" class="atts">
                <a v-for="a in m.attachments" :key="a.id" :href="a.url" target="_blank" rel="noopener">
                  <img v-if="/^image\/(png|jpeg|gif|webp)$/.test(a.contentType)" :src="a.url" :alt="a.filename" class="thumb" loading="lazy" />
                  <template v-else><el-icon><Document /></el-icon> {{ a.filename }}</template>
                </a>
              </div>
              <div class="meta small">
                <span :title="dateTime(m.createdAt)">{{ timeAgo(m.createdAt) }}</span>
                <span v-if="m.direction === 'out' && m.status === 'sent'"><el-icon><Check /></el-icon></span>
                <span v-if="m.status === 'queued'">{{ t('sending…') }}</span>
                <span v-if="m.status === 'failed'" class="failed">{{ t('failed') }}: {{ m.error }}</span>
                <a v-if="m.aiRunId" @click="runId = m.aiRunId">{{ t('AI run') }}</a>
                <a v-if="m.originalText" @click="showOriginal[m.id] = !showOriginal[m.id]">{{ showOriginal[m.id] ? t('Hide what I wrote') : t('Translated · show what was written') }}</a>
                <a v-if="m.direction === 'in' && conv.aiTier !== null" @click="translate(m)">{{ t('Translate') }}</a>
                <a v-if="m.html" @click="showHtml[m.id] = !showHtml[m.id]">{{ showHtml[m.id] ? t('Hide original') : t('Show original') }}</a>
                <a v-if="m.direction === 'out' && m.kind === 'message' && can('kb.write')" @click="saveToKb(m)">{{ t('Save to KB') }}</a>
              </div>
            </div>
          </div>
        </template>
      </div>

      <div v-if="can('inbox.reply')" class="composer" :class="{ note: mode === 'note' }">
        <div class="row tabs">
          <button :class="{ on: mode === 'reply' }" @click="mode = 'reply'">{{ t('Reply') }}</button>
          <button :class="{ on: mode === 'note' }" @click="mode = 'note'">{{ t('Private note') }}</button>
          <span class="grow" />
          <el-popover placement="top" :width="300" trigger="click">
            <template #reference>
              <el-button size="small" :icon="MagicStick" :loading="drafting">{{ pendingDraft ? t('New AI draft') : t('AI draft') }}</el-button>
            </template>
            <el-input v-model="draftInstruction" size="small" :placeholder="t('Optional: e.g. shorter, more formal')" @keydown.enter="requestDraft" />
            <el-button style="margin-top: 8px; width: 100%" type="primary" size="small" :loading="drafting" @click="requestDraft">{{ t('Write draft') }}</el-button>
          </el-popover>
          <el-button size="small" text @click="summarize">{{ t('Summarize') }}</el-button>
        </div>
        <div v-if="macroMatches.length" class="macros">
          <div v-for="m in macroMatches" :key="m.id" class="macro" @mousedown.prevent="useMacro(m.id)">
            <b>{{ m.name }}</b> <span class="muted ellipsis">{{ m.body }}</span>
          </div>
        </div>
        <el-input
          v-model="text"
          type="textarea"
          :autosize="{ minRows: 3, maxRows: 12 }"
          :placeholder="mode === 'note' ? t('Only agents see notes. Use @name to mention.') : t('Type a reply… ( / for canned responses, ⌘/Ctrl+Enter to send)')"
          @keydown="onKeydown"
        />
        <div v-if="pendingAttachments.length" class="row" style="flex-wrap: wrap; margin-top: 6px">
          <el-tag v-for="(a, i) in pendingAttachments" :key="a.id" closable size="small" @close="pendingAttachments.splice(i, 1)">{{ a.filename }}</el-tag>
        </div>
        <div class="row" style="margin-top: 8px">
          <label v-if="mode === 'reply'" class="attach"><el-icon><Paperclip /></el-icon><input type="file" multiple hidden @change="upload" /></label>
          <el-dropdown v-if="mode === 'reply'" trigger="click" :disabled="!text.trim() || rewriting" @command="rewrite">
            <el-button size="small" text :loading="rewriting" :disabled="!text.trim()">{{ t('Rewrite') }}</el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="friendly">{{ t('Friendlier') }}</el-dropdown-item>
                <el-dropdown-item command="formal">{{ t('More formal') }}</el-dropdown-item>
                <el-dropdown-item command="shorter">{{ t('Shorter') }}</el-dropdown-item>
                <el-dropdown-item command="fix">{{ t('Fix spelling & grammar') }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-button v-if="beforeRewrite !== null" size="small" text @click="undoRewrite">{{ t('Undo rewrite') }}</el-button>
          <el-button v-if="mode === 'reply' && conv.language && !conv.language.toLowerCase().startsWith(locale.slice(0, 2))" size="small" text :loading="translating" :disabled="!text.trim()" @click="translateReply">
            {{ t('Translate to customer\'s language ({lang})', { lang: conv.language }) }}
          </el-button>
          <el-button v-if="beforeTranslate !== null" size="small" text @click="undoTranslate">{{ t('Undo translation') }}</el-button>
          <span class="grow" />
          <el-button v-if="mode === 'reply' && can('inbox.manage')" size="small" :disabled="!text.trim()" @click="send('resolved')">{{ t('Send and resolve') }}</el-button>
          <el-button type="primary" size="small" :loading="sending" :disabled="!text.trim()" @click="send()">{{ mode === 'note' ? t('Add note') : t('Send') }}</el-button>
        </div>
      </div>
    </div>
    <ContactPanel :conversation="conv" @changed="load(false); emit('changed')" @insert-macro="useMacro" @insert-text="insertText" />
    <AiRunDrawer :id="runId" @close="runId = null" />
    <el-dialog v-model="mergeOpen" :title="t('Merge into another conversation…')" width="460px">
      <p class="muted small">{{ t('This conversation\'s messages move into the one you pick; this one is removed. Only conversations of the same customer can be merged.') }}</p>
      <div v-if="!mergeCandidates.length" class="muted">{{ t('No other conversations with this customer.') }}</div>
      <div v-for="m in mergeCandidates" :key="m.id" class="merge-row" @click="mergeInto(m.id)">
        <span class="grow ellipsis">#{{ m.number }} {{ m.subject }}</span><span class="pill">{{ t(`status.${m.status}`) }}</span>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.conv-wrap { display: flex; flex: 1; min-width: 0; height: 100%; }
.center { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.head { display: flex; align-items: center; gap: 10px; padding: 10px 16px; border-bottom: 1px solid var(--ch-border); background: var(--ch-surface); }
.back { display: none; }
.title { font-weight: 600; font-size: 15px; }
.timeline { flex: 1; overflow: auto; padding: 16px 20px; display: flex; flex-direction: column; gap: 10px; }
.event { align-self: center; font-size: 12px; color: var(--ch-muted); background: var(--ch-surface-2); padding: 3px 10px; border-radius: 10px; }
.msg { display: flex; }
.msg.out { justify-content: flex-end; }
.msg.internal { justify-content: flex-end; }
.bubble { overflow-wrap: anywhere; max-width: min(640px, 80%); background: var(--ch-surface); border: 1px solid var(--ch-border); border-radius: 12px; padding: 8px 12px; }
.msg.out .bubble { background: var(--ch-out); color: var(--ch-out-text); border-color: var(--ch-out); }
.msg.out .bubble .meta, .msg.out .bubble .who { color: rgba(255, 255, 255, 0.75); }
.msg.out .bubble .meta a { color: #fff; }
.msg.note .bubble { background: var(--ch-note); border-color: var(--ch-note-border); color: var(--ch-text); }
.who { color: var(--ch-muted); margin-bottom: 2px; font-weight: 600; }
.meta { display: flex; gap: 10px; color: var(--ch-muted); margin-top: 4px; align-items: center; flex-wrap: wrap; }
.meta a { cursor: pointer; }
.failed { color: #e5484d; }
.merge-row { display: flex; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--ch-border); cursor: pointer; }
.sla-late { color: #e5484d; font-weight: 600; }
.translation { border-top: 1px dashed var(--ch-border); margin-top: 6px; padding-top: 6px; opacity: 0.9; }
.html { width: 100%; min-height: 240px; border: 1px solid var(--ch-border); border-radius: 6px; margin-top: 6px; background: #fff; }
.atts { display: flex; flex-direction: column; gap: 2px; margin-top: 6px; }
.msg.out .atts a { color: #fff; }
.thumb { display: block; max-width: 220px; max-height: 220px; border-radius: 8px; margin-top: 4px; }
.draft { align-self: flex-end; width: min(640px, 85%); background: var(--ch-ai); border: 1px dashed var(--ch-ai-border); border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px; }
.draft.sent { opacity: 0.6; }
.actions { flex-wrap: wrap; }
.summary { background: var(--ch-ai); }
.composer { border-top: 1px solid var(--ch-border); padding: 10px 16px 12px; background: var(--ch-surface); position: relative; }
.composer.note { background: var(--ch-note); }
.tabs { margin-bottom: 8px; }
.tabs button { background: none; border: 0; padding: 4px 10px; border-radius: 6px; cursor: pointer; color: var(--ch-muted); font-size: 13px; }
.tabs button.on { background: var(--ch-brand-soft); color: var(--ch-brand); font-weight: 600; }
.attach { cursor: pointer; color: var(--ch-muted); display: inline-flex; padding: 4px; }
.macros { position: absolute; bottom: 100%; left: 16px; right: 16px; background: var(--ch-surface); border: 1px solid var(--ch-border); border-radius: 8px; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.12); overflow: hidden; z-index: 4; }
.macro { padding: 8px 12px; cursor: pointer; display: flex; gap: 8px; }
.macro:hover { background: var(--ch-surface-2); }
@media (max-width: 760px) {
  .back { display: inline-flex; }
}
</style>
