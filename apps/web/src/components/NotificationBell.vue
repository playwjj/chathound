<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Bell } from '@element-plus/icons-vue';
import { api } from '../api';
import { t } from '../i18n';
import { timeAgo } from '../format';

type Item = { id: string; kind: 'mention' | 'assign' | 'reply' | 'sla'; conversationId: string; actorName: string; text: string; read: boolean; createdAt: string };
const router = useRouter();
const unread = ref(0);
const items = ref<Item[]>([]);
const open = ref(false);
const loading = ref(false);

async function refreshCount() {
  unread.value = (await api.get<{ unread: number }>('/notifications/unread-count').catch(() => ({ unread: unread.value }))).unread;
}
async function loadList() {
  loading.value = true;
  try {
    const r = await api.get<{ data: Item[]; unread: number }>('/notifications', { pageSize: 30 });
    items.value = r.data;
    unread.value = r.unread;
  } finally {
    loading.value = false;
  }
}
function onShow() {
  void loadList();
}
async function go(n: Item) {
  open.value = false;
  if (!n.read) {
    n.read = true;
    unread.value = (await api.post<{ unread: number }>(`/notifications/${n.id}/read`)).unread;
  }
  router.push(`/inbox/${n.conversationId}`);
}
async function readAll() {
  unread.value = (await api.post<{ unread: number }>('/notifications/read-all', {})).unread;
  items.value.forEach((n) => (n.read = true));
}
const label = (n: Item) =>
  n.kind === 'mention'
    ? t('{name} mentioned you', { name: n.actorName })
    : n.kind === 'assign'
      ? t('{name} assigned a conversation to you', { name: n.actorName })
      : n.kind === 'reply'
        ? t('New reply from the customer')
        : t('Reply time (SLA) passed');

const onPing = () => {
  void refreshCount();
  if (open.value) void loadList();
};
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  void refreshCount();
  timer = setInterval(refreshCount, 60_000);
  window.addEventListener('chd:notify', onPing);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  window.removeEventListener('chd:notify', onPing);
});
</script>

<template>
  <el-popover v-model:visible="open" trigger="click" placement="right-end" :width="360" popper-class="bell-pop" @show="onShow">
    <template #reference>
      <button class="rail-item bell" :title="t('Notifications')" :aria-label="t('Notifications')">
        <el-icon :size="18"><Bell /></el-icon>
        <span v-if="unread" class="badge">{{ unread > 99 ? '99+' : unread }}</span>
      </button>
    </template>
    <div class="head">
      <b class="grow">{{ t('Notifications') }}</b>
      <el-button v-if="unread" text size="small" @click="readAll">{{ t('Mark all as read') }}</el-button>
    </div>
    <div v-loading="loading" class="list">
      <div v-for="n in items" :key="n.id" class="item" :class="{ unread: !n.read }" role="button" tabindex="0" @click="go(n)" @keydown.enter="go(n)">
        <span class="kind" :class="n.kind" />
        <div class="body">
          <div class="what">{{ label(n) }}</div>
          <div class="text ellipsis">{{ n.text }}</div>
          <div class="when">{{ timeAgo(n.createdAt) }}</div>
        </div>
      </div>
      <el-empty v-if="!loading && !items.length" :description="t('Nothing new')" :image-size="60" />
    </div>
  </el-popover>
</template>

<style scoped>
.bell { position: relative; }
.badge { position: absolute; top: 2px; right: 12px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: #ef4444; color: #fff; font-size: 10px; line-height: 16px; font-weight: 600; }
.head { display: flex; align-items: center; margin-bottom: 6px; }
.list { max-height: 420px; overflow: auto; margin: 0 -12px; }
.item { display: flex; gap: 10px; padding: 9px 12px; cursor: pointer; }
.item:hover, .item:focus-visible { background: var(--ch-surface-2); outline: none; }
.item.unread .what { font-weight: 600; }
.kind { width: 8px; height: 8px; border-radius: 50%; margin-top: 6px; flex: none; background: transparent; }
.item.unread .kind { background: var(--ch-brand); }
.item.unread .kind.sla { background: #ef4444; }
.body { min-width: 0; flex: 1; }
.what { font-size: 13px; }
.text { font-size: 12px; color: var(--ch-muted); }
.when { font-size: 11px; color: var(--ch-muted); margin-top: 2px; }
</style>
