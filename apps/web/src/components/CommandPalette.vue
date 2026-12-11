<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';
import { can, session } from '../session';
import { t } from '../i18n';
import { themeMode, setTheme } from '../theme';
import { timeAgo } from '../format';

type Item = { key: string; group: string; label: string; hint?: string; run: () => void | Promise<unknown> };

const router = useRouter();
const open = ref(false);
const q = ref('');
const active = ref(0);
const input = ref<HTMLInputElement | null>(null);
const results = ref<{ conversations: any[]; customers: any[]; articles: any[] }>({ conversations: [], customers: [], articles: [] });
const searching = ref(false);
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

const go = (path: string) => () => router.push(path);
const commands = computed<Item[]>(() =>
  [
    { key: 'inbox', label: t('Go to inbox'), perm: 'inbox.read', run: go('/inbox') },
    { key: 'mine', label: t('My open conversations'), perm: 'inbox.read', run: go('/inbox?folder=mine') },
    { key: 'customers', label: t('Go to customers'), perm: 'customers.read', run: go('/customers') },
    { key: 'kb', label: t('Go to knowledge base'), perm: 'kb.read', run: go('/knowledge') },
    { key: 'kb-new', label: t('New article'), perm: 'kb.write', run: go('/knowledge?new=1') },
    { key: 'reports', label: t('Go to reports'), perm: 'reports.read', run: go('/reports') },
    { key: 'settings', label: t('Settings'), perm: '', run: go('/settings') },
    { key: 'macros', label: t('Canned responses'), perm: 'inbox.read', run: go('/settings/macros') },
    { key: 'automation', label: t('Automation'), perm: 'automation.manage', run: go('/settings/automation') },
    { key: 'agents', label: t('Agents'), perm: 'users.manage', run: go('/settings/agents') },
    { key: 'teams', label: t('Teams'), perm: 'users.manage', run: go('/settings/teams') },
    { key: 'health', label: t('System health'), perm: 'stores.manage', run: go('/settings/health') },
    { key: 'profile', label: t('Profile'), perm: '', run: go('/profile') },
    {
      key: 'away',
      label: session.me?.availability === 'away' ? t('Set yourself online') : t('Set yourself away'),
      perm: '',
      run: async () => (session.me = await api.patch('/auth/me', { availability: session.me?.availability === 'away' ? 'online' : 'away' })),
    },
    { key: 'theme', label: themeMode.value === 'dark' ? t('Light theme') : t('Dark theme'), perm: '', run: () => setTheme(themeMode.value === 'dark' ? 'light' : 'dark') },
  ]
    .filter((c) => !c.perm || can(c.perm))
    .map((c) => ({ ...c, group: t('Actions') })),
);

const items = computed<Item[]>(() => {
  const term = q.value.trim().toLowerCase();
  const cmds = term ? commands.value.filter((c) => c.label.toLowerCase().includes(term)) : commands.value;
  const r = results.value;
  return [
    ...r.conversations.map((c) => ({
      key: `c:${c.id}`,
      group: t('Conversations'),
      label: `#${c.number} ${c.customer?.name || c.customer?.email || t('Visitor')}`,
      hint: [c.subject || c.preview || '', timeAgo(c.lastMessageAt)].filter(Boolean).join(' · '),
      run: go(`/inbox/${c.id}`),
    })),
    ...r.customers.map((c) => ({ key: `u:${c.id}`, group: t('Customers'), label: c.name || c.email || t('Visitor'), hint: c.name ? (c.email ?? '') : '', run: go(`/customers?open=${c.id}`) })),
    ...r.articles.map((a) => ({ key: `a:${a.id}`, group: t('Knowledge base'), label: a.title, run: go(`/knowledge?open=${a.id}`) })),
    ...cmds,
  ];
});

let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
watch(q, (v) => {
  active.value = 0;
  clearTimeout(timer);
  const term = v.trim();
  if (term.length < 2) {
    results.value = { conversations: [], customers: [], articles: [] };
    return;
  }
  timer = setTimeout(async () => {
    const mine = ++seq;
    searching.value = true;
    try {
      const r = await api.get<any>('/search', { q: term, storeId: session.storeId || undefined });
      if (mine === seq) results.value = { conversations: r.conversations.data, customers: r.customers.data, articles: r.articles.data };
    } catch {
      /* keep the commands */
    } finally {
      if (mine === seq) searching.value = false;
    }
  }, 200);
});

function show() {
  open.value = true;
  q.value = '';
  active.value = 0;
  void nextTick(() => input.value?.focus());
}
async function pick(i: Item | undefined) {
  if (!i) return;
  open.value = false;
  await i.run();
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    active.value = Math.min(items.value.length - 1, active.value + 1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    active.value = Math.max(0, active.value - 1);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    void pick(items.value[active.value]);
  } else if (e.key === 'Escape') {
    open.value = false;
  }
  void nextTick(() => document.querySelector('.cmdk .it.on')?.scrollIntoView({ block: 'nearest' }));
}
function onGlobal(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (open.value) open.value = false;
    else show();
  }
}
onMounted(() => {
  window.addEventListener('keydown', onGlobal);
  window.addEventListener('chd:palette', show);
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobal);
  window.removeEventListener('chd:palette', show);
});
const groupStart = (i: number) => i === 0 || items.value[i - 1].group !== items.value[i].group;
defineExpose({ show });
const shortcut = isMac ? '⌘K' : 'Ctrl K';
defineOptions({ name: 'CommandPalette' });
</script>

<template>
  <el-dialog v-model="open" class="cmdk" width="560px" :show-close="false" top="12vh" append-to-body :aria-label="t('Command palette')">
    <div class="box">
      <input ref="input" v-model="q" class="q" :placeholder="t('Search conversations, customers, articles or type a command')" @keydown="onKey" />
      <span class="kbd">{{ shortcut }}</span>
    </div>
    <div class="list" role="listbox">
      <template v-for="(it, i) in items" :key="it.key">
        <div v-if="groupStart(i)" class="group">{{ it.group }}</div>
        <div class="it" :class="{ on: i === active }" role="option" :aria-selected="i === active" @mousemove="active = i" @click="pick(it)">
          <span class="label ellipsis">{{ it.label }}</span>
          <span v-if="it.hint" class="hint ellipsis">{{ it.hint }}</span>
        </div>
      </template>
      <div v-if="!items.length" class="empty">{{ searching ? t('Searching…') : t('No results') }}</div>
    </div>
  </el-dialog>
</template>

<style>
.cmdk .el-dialog__header { display: none; }
.cmdk .el-dialog__body { padding: 0; }
.cmdk .box { display: flex; align-items: center; border-bottom: 1px solid var(--ch-border); padding: 0 14px; }
.cmdk .q { flex: 1; border: 0; outline: none; background: transparent; color: inherit; font-size: 16px; padding: 14px 0; }
.cmdk .kbd { font-size: 11px; color: var(--ch-muted); border: 1px solid var(--ch-border); border-radius: 4px; padding: 1px 5px; }
.cmdk .list { max-height: 55vh; overflow: auto; padding: 6px 0; }
.cmdk .group { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--ch-muted); padding: 8px 14px 4px; }
.cmdk .it { display: flex; gap: 10px; align-items: baseline; padding: 7px 14px; cursor: pointer; }
.cmdk .it.on { background: var(--ch-surface-2); }
.cmdk .label { flex: none; max-width: 60%; }
.cmdk .hint { color: var(--ch-muted); font-size: 12px; min-width: 0; }
.cmdk .empty { padding: 18px 14px; color: var(--ch-muted); }
</style>
