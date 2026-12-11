<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Search } from '@element-plus/icons-vue';
import { api, errorText, type Page } from '../api';
import { ElMessage } from 'element-plus';
import { can, session } from '../session';
import { t } from '../i18n';
import { timeAgo, initials, hue } from '../format';
import ConversationPane from '../components/ConversationPane.vue';

export interface ConvItem {
  id: string;
  number: number;
  channelKind: string;
  subject: string | null;
  status: string;
  priority: string;
  assignee: { id: string; name: string } | null;
  team: { id: string; name: string } | null;
  customer: { id: string; name: string | null; email: string | null };
  intent: string | null;
  aiTier: string | null;
  needsHuman: boolean;
  sla: { dueAt: string | null; breached: boolean };
  tags: string[];
  preview: string | null;
  lastMessageAt: string;
}

const route = useRoute();
const router = useRouter();
const selectedId = computed(() => (route.params.id as string) || '');

/** Folders (left) and tabs (list header), like Chatwoot: Mine / Unassigned / All. */
const filter = reactive({ assignee: 'all' as 'me' | 'unassigned' | 'all', status: 'open', needsHuman: false, mentioned: false, tag: '', team: '', q: '' });
type Team = { id: string; name: string; openConversations: number; members: Array<{ id: string; name: string }> };
const teams = ref<Team[]>([]);
const myTeams = computed(() => teams.value.filter((tm) => tm.members.some((m) => m.id === session.me?.id)));
const list = ref<ConvItem[]>([]);
const total = ref(0);
const page = ref(1);
const loading = ref(false);
const topTags = ref<Array<{ tag: string; count: number }>>([]);
const counts = ref<{ byStatus: Record<string, number>; mine: number; unassigned: number; needsHuman: number; mentions: number } | null>(null);

async function load(reset = true) {
  if (reset) page.value = 1;
  loading.value = true;
  try {
    const res = await api.get<Page<ConvItem>>('/conversations', {
      storeId: session.storeId,
      status: filter.status === 'all' ? undefined : filter.status,
      assignee: filter.assignee === 'all' ? undefined : filter.assignee,
      needsHuman: filter.needsHuman || undefined,
      mentioned: filter.mentioned ? 'me' : undefined,
      ...(filter.mentioned && { status: undefined }),
      tag: filter.tag || undefined,
      teamId: filter.team || undefined,
      q: filter.q || undefined,
      page: page.value,
      pageSize: 30,
    });
    list.value = reset ? res.data : [...list.value, ...res.data];
    total.value = res.total;
  } finally {
    loading.value = false;
  }
  counts.value = await api.get('/conversations/counts', { storeId: session.storeId });
  topTags.value = await api.get('/conversations/tags', { storeId: session.storeId });
  teams.value = await api.get<Team[]>('/teams').catch(() => []);
}

// ---- multi-select and bulk actions
const selected = ref<string[]>([]);
const agents = ref<Array<{ id: string; displayName: string }>>([]);
const bulkTag = ref('');
function toggle(id: string) {
  selected.value = selected.value.includes(id) ? selected.value.filter((x) => x !== id) : [...selected.value, id];
}
function selectAll() {
  selected.value = selected.value.length === list.value.length ? [] : list.value.map((c) => c.id);
}
async function bulk(body: Record<string, unknown>) {
  try {
    const r = await api.post<{ updated: number; failed: number }>('/conversations/bulk', { ids: selected.value, ...body });
    ElMessage.success(t('{n} conversations updated', { n: r.updated }) + (r.failed ? ` · ${t('{n} failed', { n: r.failed })}` : ''));
    selected.value = [];
    bulkTag.value = '';
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}

// ---- keyboard shortcuts (not while typing)
const showKeys = ref(false);
const searchInput = ref<{ focus: () => void } | null>(null);
function step(d: number) {
  if (!list.value.length) return;
  const i = list.value.findIndex((c) => c.id === selectedId.value);
  const next = list.value[Math.max(0, Math.min(list.value.length - 1, i < 0 ? 0 : i + d))];
  if (next) open(next.id);
}
async function quick(body: Record<string, unknown>) {
  if (!selectedId.value || !can('inbox.manage')) return;
  try {
    await api.patch(`/conversations/${selectedId.value}`, body);
    await load();
    liveTick.value++;
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
function onKey(e: KeyboardEvent) {
  const el = e.target as HTMLElement | null;
  if (e.metaKey || e.ctrlKey || e.altKey || (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)))) return;
  const actions: Record<string, () => void> = {
    j: () => step(1),
    k: () => step(-1),
    e: () => void quick({ status: 'resolved' }).then(() => step(0)),
    o: () => void quick({ status: 'open' }),
    a: () => void quick({ assigneeId: session.me?.id }),
    r: () => window.dispatchEvent(new CustomEvent('chd:compose', { detail: 'reply' })),
    n: () => window.dispatchEvent(new CustomEvent('chd:compose', { detail: 'note' })),
    '/': () => searchInput.value?.focus(),
    '?': () => (showKeys.value = !showKeys.value),
  };
  const fn = actions[e.key];
  if (fn) {
    e.preventDefault();
    fn();
  }
}
const KEYS: Array<[string, string]> = [
  ['j / k', 'Next / previous conversation'],
  ['e', 'Resolve'],
  ['o', 'Reopen'],
  ['a', 'Assign to me'],
  ['r', 'Reply'],
  ['n', 'Private note'],
  ['/', 'Search'],
  ['⌘/Ctrl + Enter', 'Send'],
  ['?', 'Show shortcuts'],
];

function more() {
  page.value++;
  void load(false);
}

function open(id: string) {
  router.push({ name: 'inbox', params: { id } });
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => filter.q, () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => load(), 300);
});
watch(() => [filter.assignee, filter.status, filter.needsHuman, filter.mentioned, filter.tag, filter.team], () => load());

function folder(kind: 'mine' | 'unassigned' | 'all' | 'human' | 'mentions') {
  filter.needsHuman = kind === 'human';
  filter.mentioned = kind === 'mentions';
  filter.assignee = kind === 'mine' ? 'me' : kind === 'unassigned' ? 'unassigned' : 'all';
  filter.status = 'open';
  filter.team = '';
}
/** A team folder: 'mine' = all my teams. */
function teamFolder(id: string) {
  folder('all');
  filter.team = id;
}
const activeFolder = computed(() => (filter.team ? `team:${filter.team}` : filter.mentioned ? 'mentions' : filter.needsHuman ? 'human' : filter.assignee === 'me' ? 'mine' : filter.assignee === 'unassigned' ? 'unassigned' : 'all'));

// Live updates (SSE). Events are hints: refetch the list, the open conversation listens too.
const paneKey = ref(0);
const liveTick = ref(0);
let es: EventSource | null = null;
let reloadTimer: ReturnType<typeof setTimeout> | undefined;
function connect() {
  es?.close();
  es = new EventSource(`/v1/events/stream?storeId=${encodeURIComponent(session.storeId)}`);
  const onEvent = (ev: MessageEvent) => {
    const data = JSON.parse(ev.data) as { conversationId: string; type: string; data?: { mentions?: string[]; by?: string } };
    if (data.type === 'note.mentioned') {
      if (data.data?.mentions?.includes(session.me?.id ?? '') && 'Notification' in window && Notification.permission === 'granted') {
        new Notification('ChatHound', { body: t('{name} mentioned you in a note', { name: data.data.by ?? '' }) });
      }
    }
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => load(), 400);
    if (data.conversationId === selectedId.value) liveTick.value++;
    else if (data.type === 'message.created' && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      new Notification('ChatHound', { body: t('New activity in a conversation') });
    }
  };
  for (const type of ['conversation.created', 'conversation.updated', 'message.created', 'message.updated', 'ai.draft_ready', 'note.mentioned']) es.addEventListener(type, onEvent);
}

onMounted(() => {
  void load();
  connect();
  window.addEventListener('keydown', onKey);
  void api.get('/users/directory').then((a) => (agents.value = a));
  if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission().catch(() => {});
});
onBeforeUnmount(() => {
  es?.close();
  window.removeEventListener('keydown', onKey);
});

function onChanged() {
  void load();
}
const nowTick = ref(Date.now());
const tickTimer = setInterval(() => (nowTick.value = Date.now()), 30_000);
onBeforeUnmount(() => clearInterval(tickTimer));
const dueSoon = (d: string) => new Date(d).getTime() - nowTick.value < 10 * 60_000;
function dueIn(d: string) {
  const m = Math.round((new Date(d).getTime() - nowTick.value) / 60_000);
  if (m <= 0) return t('now');
  return m < 60 ? t('{n}m', { n: m }) : m < 1440 ? t('{n}h', { n: Math.round(m / 60) }) : t('{n}d', { n: Math.round(m / 1440) });
}
const tierClass = (tier: string | null) => (tier ? tier.toLowerCase() : '');
</script>

<template>
  <div class="inbox" :class="{ 'has-selection': !!selectedId }">
    <aside class="folders">
      <div class="folders-title">{{ t('Conversations') }}</div>
      <button :class="{ on: activeFolder === 'mine' }" @click="folder('mine')">
        {{ t('Mine') }} <span class="count">{{ counts?.mine ?? '' }}</span>
      </button>
      <button :class="{ on: activeFolder === 'unassigned' }" @click="folder('unassigned')">
        {{ t('Unassigned') }} <span class="count">{{ counts?.unassigned ?? '' }}</span>
      </button>
      <button :class="{ on: activeFolder === 'all' }" @click="folder('all')">
        {{ t('All') }} <span class="count">{{ counts?.byStatus.open ?? '' }}</span>
      </button>
      <button :class="{ on: activeFolder === 'human' }" @click="folder('human')">
        {{ t('Needs human') }} <span class="count warn">{{ counts?.needsHuman || '' }}</span>
      </button>
      <button :class="{ on: activeFolder === 'mentions' }" @click="folder('mentions')">
        {{ t('Mentions') }} <span class="count warn">{{ counts?.mentions || '' }}</span>
      </button>
      <template v-if="teams.length">
        <div class="folders-title" style="margin-top: 16px">{{ t('Teams') }}</div>
        <button v-if="myTeams.length" :class="{ on: activeFolder === 'team:mine' }" @click="teamFolder('mine')">
          {{ t('My teams') }} <span class="count">{{ myTeams.reduce((n, tm) => n + tm.openConversations, 0) || '' }}</span>
        </button>
        <button v-for="tm in teams" :key="tm.id" :class="{ on: activeFolder === `team:${tm.id}` }" @click="teamFolder(tm.id)">
          <span class="ellipsis">{{ tm.name }}</span> <span class="count">{{ tm.openConversations || '' }}</span>
        </button>
      </template>
      <div class="folders-title" style="margin-top: 16px">{{ t('Status') }}</div>
      <button v-for="s in ['open', 'pending', 'snoozed', 'resolved', 'all']" :key="s" :class="{ on: filter.status === s }" @click="filter.status = s">
        {{ t(`status.${s}`) }} <span class="count">{{ s !== 'all' ? (counts?.byStatus[s] ?? '') : '' }}</span>
      </button>
      <template v-if="topTags.length || filter.tag">
        <div class="folders-title" style="margin-top: 16px">{{ t('Tags') }}</div>
        <button v-for="tg in topTags" :key="tg.tag" :class="{ on: filter.tag === tg.tag }" @click="filter.tag = filter.tag === tg.tag ? '' : tg.tag">
          #{{ tg.tag }} <span class="count">{{ tg.count }}</span>
        </button>
        <el-tag v-if="filter.tag && !topTags.some((x) => x.tag === filter.tag)" closable @close="filter.tag = ''">#{{ filter.tag }}</el-tag>
      </template>
    </aside>

    <section class="list">
      <div class="list-head">
        <el-input ref="searchInput" v-model="filter.q" :prefix-icon="Search" :placeholder="t('Search messages, emails, order or #number')" clearable />
      </div>
      <div v-if="selected.length" class="bulk">
        <div class="row">
          <el-checkbox :model-value="selected.length === list.length" :indeterminate="selected.length < list.length" @change="selectAll" />
          <b class="grow">{{ t('{n} selected', { n: selected.length }) }}</b>
          <el-button text size="small" @click="selected = []">{{ t('Clear') }}</el-button>
        </div>
        <div class="row wrap">
          <el-button size="small" type="success" @click="bulk({ status: 'resolved' })">{{ t('Resolve') }}</el-button>
          <el-dropdown size="small" trigger="click" @command="(s: string) => bulk({ status: s })">
            <el-button size="small">{{ t('Status') }}</el-button>
            <template #dropdown><el-dropdown-menu><el-dropdown-item v-for="st in ['open', 'pending', 'snoozed']" :key="st" :command="st">{{ t(`status.${st}`) }}</el-dropdown-item></el-dropdown-menu></template>
          </el-dropdown>
          <el-dropdown size="small" trigger="click" @command="(a: string) => bulk({ assigneeId: a === '-' ? null : a })">
            <el-button size="small">{{ t('Assign') }}</el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-for="a in agents" :key="a.id" :command="a.id">{{ a.displayName }}</el-dropdown-item>
                <el-dropdown-item command="-" divided>{{ t('Unassign') }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-dropdown v-if="teams.length" size="small" trigger="click" @command="(id: string) => bulk({ teamId: id === '-' ? null : id })">
            <el-button size="small">{{ t('Team') }}</el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item v-for="tm in teams" :key="tm.id" :command="tm.id">{{ tm.name }}</el-dropdown-item>
                <el-dropdown-item command="-" divided>{{ t('No team') }}</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <el-input v-model="bulkTag" size="small" :placeholder="t('+ tag')" style="width: 90px" @keydown.enter="bulkTag.trim() && bulk({ addTags: [bulkTag.trim()] })" />
        </div>
      </div>
      <div v-loading="loading && !list.length" class="items">
        <div v-for="c in list" :key="c.id" class="item" :class="{ on: c.id === selectedId, picked: selected.includes(c.id) }" @click="open(c.id)">
          <div class="pick" @click.stop="can('inbox.manage') && toggle(c.id)">
            <div class="avatar" :style="{ background: hue(c.customer.email ?? c.customer.id) }">{{ initials(c.customer.name ?? c.customer.email) }}</div>
            <el-checkbox v-if="can('inbox.manage')" class="check" :model-value="selected.includes(c.id)" />
          </div>
          <div class="grow">
            <div class="row">
              <span class="name ellipsis grow">{{ c.customer.name || c.customer.email || t('Visitor') }}</span>
              <span class="muted small">{{ timeAgo(c.lastMessageAt) }}</span>
            </div>
            <div class="subject ellipsis">
              <span class="muted">#{{ c.number }}</span> {{ c.subject || '' }}
            </div>
            <div class="preview ellipsis muted">{{ c.preview }}</div>
            <div class="row meta">
              <span class="pill">{{ c.channelKind === 'email' ? t('Email') : t('Chat') }}</span>
              <span v-if="c.aiTier" class="pill" :class="tierClass(c.aiTier)" :title="c.intent ?? ''">{{ c.intent ? t(`intent.${c.intent}`) : '' }} · {{ c.aiTier }}</span>
              <span v-if="c.needsHuman" class="pill c">{{ t('Needs human') }}</span>
              <span v-if="c.sla.breached || (c.sla.dueAt && new Date(c.sla.dueAt).getTime() <= nowTick)" class="pill c">{{ t('SLA overdue') }}</span>
              <span v-else-if="c.sla.dueAt" class="pill" :class="{ c: dueSoon(c.sla.dueAt) }" :title="t('Reply due')">⏱ {{ dueIn(c.sla.dueAt) }}</span>
              <span v-if="c.priority === 'high' || c.priority === 'urgent'" class="pill c">{{ t(`priority.${c.priority}`) }}</span>
              <span v-for="tag in c.tags.slice(0, 2)" :key="tag" class="pill" @click.stop="filter.tag = tag">#{{ tag }}</span>
              <span v-if="c.team && filter.team !== c.team.id" class="pill">{{ c.team.name }}</span>
              <span class="grow" />
              <span v-if="c.assignee" class="muted small ellipsis" style="max-width: 80px">{{ c.assignee.name }}</span>
            </div>
          </div>
        </div>
        <el-empty v-if="!loading && !list.length" :description="t('No conversations here')" :image-size="80" />
        <div v-if="list.length < total" class="more"><el-button text @click="more">{{ t('Load more') }}</el-button></div>
      </div>
    </section>

    <section class="pane">
      <ConversationPane v-if="selectedId" :id="selectedId" :key="`${selectedId}-${paneKey}`" :live="liveTick" @changed="onChanged" @back="router.push('/inbox')" />
      <div v-else class="empty-pane">
        <el-empty :description="t('Select a conversation')">
          <span class="muted small">{{ t('Press ? for keyboard shortcuts') }}</span>
        </el-empty>
      </div>
    </section>
    <el-dialog v-model="showKeys" :title="t('Keyboard shortcuts')" width="380px">
      <div v-for="[k, label] in KEYS" :key="k" class="key-row"><kbd>{{ k }}</kbd><span>{{ t(label) }}</span></div>
    </el-dialog>
  </div>
</template>

<style scoped>
.inbox { display: flex; height: 100%; }
.folders { width: 190px; border-right: 1px solid var(--ch-border); background: var(--ch-surface); padding: 14px 10px; flex-shrink: 0; overflow: auto; }
.folders-title { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--ch-muted); margin: 4px 8px 6px; }
.folders button { width: 100%; display: flex; justify-content: space-between; align-items: center; background: none; border: 0; padding: 7px 10px; border-radius: 6px; color: var(--ch-text); cursor: pointer; font-size: 13px; text-align: left; }
.folders button:hover { background: var(--ch-surface-2); }
.folders button.on { background: var(--ch-brand-soft); color: var(--ch-brand); font-weight: 600; }
.count { font-size: 11px; color: var(--ch-muted); }
.count.warn { color: #d93026; font-weight: 600; }
.list { width: 340px; border-right: 1px solid var(--ch-border); display: flex; flex-direction: column; flex-shrink: 0; background: var(--ch-surface); }
.list-head { padding: 12px; border-bottom: 1px solid var(--ch-border); }
.items { flex: 1; overflow: auto; }
.item { display: flex; gap: 10px; padding: 12px; border-bottom: 1px solid var(--ch-border); cursor: pointer; border-left: 3px solid transparent; }
.item:hover { background: var(--ch-surface-2); }
.item.on { background: var(--ch-brand-soft); border-left-color: var(--ch-brand); }
.name { font-weight: 600; }
.subject { font-size: 13px; margin-top: 2px; }
.preview { font-size: 12px; margin-top: 2px; }
.meta { margin-top: 6px; gap: 4px; flex-wrap: wrap; }
.more { text-align: center; padding: 8px; }
.bulk { padding: 8px 12px; border-bottom: 1px solid var(--ch-border); background: var(--ch-brand-soft); display: flex; flex-direction: column; gap: 6px; }
.wrap { flex-wrap: wrap; }
.pick { position: relative; width: 32px; height: 32px; flex-shrink: 0; }
.pick .check { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; background: var(--ch-surface); border-radius: 50%; height: 32px; }
.item:hover .pick .check, .item.picked .pick .check { display: flex; }
.item.picked { background: var(--ch-brand-soft); }
.key-row { display: flex; gap: 12px; align-items: center; padding: 5px 0; }
kbd { min-width: 110px; font-family: ui-monospace, Menlo, monospace; font-size: 12px; background: var(--ch-surface-2); border: 1px solid var(--ch-border); border-radius: 4px; padding: 2px 6px; }
.pane { flex: 1; min-width: 0; display: flex; }
.empty-pane { flex: 1; display: flex; align-items: center; justify-content: center; }
@media (max-width: 1100px) {
  .folders { display: none; }
}
@media (max-width: 760px) {
  .list { width: 100%; }
  .pane { display: none; }
  .has-selection .list { display: none; }
  .has-selection .pane { display: flex; }
}
</style>
