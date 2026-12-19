<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';
import { session } from '../session';
import { t } from '../i18n';

/** Right now: agents, the queue, SLA and today's totals; refreshed every 15 seconds. */
const router = useRouter();
const data = ref<any>(null);
const error = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;

async function load() {
  if (document.hidden) return;
  try {
    data.value = await api.get('/reports/live', { storeId: session.storeId });
    error.value = false;
  } catch {
    error.value = true;
  }
}
onMounted(() => {
  void load();
  timer = setInterval(load, 15_000);
});
onBeforeUnmount(() => clearInterval(timer));

const mins = (m: number | null) => (m === null ? '—' : m < 60 ? t('{n} min', { n: m }) : t('{h} h {m} min', { h: Math.floor(m / 60), m: m % 60 }));
const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);
</script>

<template>
  <div v-if="data" class="live">
    <p class="muted small">{{ t('Updated {time} · refreshes every 15 seconds · “today” starts at midnight ({tz})', { time: new Date(data.at).toLocaleTimeString(), tz: data.timezone }) }}</p>
    <div class="tiles">
      <button type="button" class="tile" :class="{ hot: data.queue.unassigned }" @click="router.push('/inbox')">
        <b>{{ data.queue.unassigned }}</b><span>{{ t('Unassigned') }}</span>
      </button>
      <div class="tile" :class="{ hot: data.queue.waiting }"><b>{{ data.queue.waiting }}</b><span>{{ t('Waiting for a reply') }}</span></div>
      <div class="tile"><b>{{ mins(data.queue.oldestWaitingMinutes) }}</b><span>{{ t('Longest wait') }}</span></div>
      <div class="tile" :class="{ hot: data.queue.needsHuman }"><b>{{ data.queue.needsHuman }}</b><span>{{ t('Needs human') }}</span></div>
      <div class="tile" :class="{ bad: data.sla.breached }"><b>{{ data.sla.breached }}</b><span>{{ t('SLA breached') }}</span></div>
      <div class="tile" :class="{ hot: data.sla.dueSoon }"><b>{{ data.sla.dueSoon }}</b><span>{{ t('Due within 30 min') }}</span></div>
    </div>

    <h3>{{ t('Today') }}</h3>
    <div class="tiles">
      <div class="tile"><b>{{ data.today.created }}</b><span>{{ t('New conversations') }}</span></div>
      <div class="tile"><b>{{ data.today.resolved }}</b><span>{{ t('Resolved') }}</span></div>
      <div class="tile"><b>{{ data.today.aiAutoReplies }}</b><span>{{ t('AI auto-replies') }}</span></div>
      <div class="tile"><b>{{ pct(data.today.aiShare) }}</b><span>{{ t('Replies sent by AI') }}</span></div>
      <div class="tile"><b>{{ mins(data.today.medianFirstResponseMinutes) }}</b><span>{{ t('Median first response') }}</span></div>
    </div>

    <h3>{{ t('Agents') }}</h3>
    <el-table :data="data.agents" size="small" class="agents">
      <el-table-column :label="t('Agent')" min-width="180">
        <template #default="{ row }">
          <span class="dot" :class="row.active && row.availability === 'online' ? 'on' : row.active ? 'away' : 'off'" />
          {{ row.name }}
        </template>
      </el-table-column>
      <el-table-column :label="t('Status')" width="160">
        <template #default="{ row }">{{ !row.active ? t('Not signed in') : row.availability === 'online' ? t('Online') : t('Away') }}</template>
      </el-table-column>
      <el-table-column prop="open" :label="t('Open conversations')" width="160" />
      <el-table-column prop="repliesToday" :label="t('Replies today')" width="140" />
    </el-table>
  </div>
  <el-alert v-else-if="error" type="error" :closable="false" :title="t('Could not load the live numbers.')" />
</template>

<style scoped>
.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.tile { all: unset; box-sizing: border-box; display: flex; flex-direction: column; gap: 2px; padding: 12px 14px; border: 1px solid var(--ch-border); border-radius: 10px; background: var(--ch-surface); }
button.tile { cursor: pointer; }
.tile b { font-size: 24px; }
.tile span { font-size: 12px; color: var(--el-text-color-secondary); }
.tile.hot { border-color: var(--el-color-warning); }
.tile.bad { border-color: var(--el-color-danger); }
h3 { margin: 18px 0 8px; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; background: var(--el-color-info-light-5); }
.dot.on { background: var(--el-color-success); }
.dot.away { background: var(--el-color-warning); }
</style>
