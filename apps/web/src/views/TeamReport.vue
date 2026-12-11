<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';
import { session } from '../session';
import { t } from '../i18n';
import { dateTime } from '../format';

const props = defineProps<{ days: number }>();
const router = useRouter();
const r = ref<any>(null);
const comments = ref<any[]>([]);
const teams = ref<Array<{ id: string; name: string }>>([]);
const teamId = ref('');
const teamName = (id: string | null) => (id ? (teams.value.find((x) => x.id === id)?.name ?? '—') : t('No team'));

async function load() {
  if (!teams.value.length) teams.value = await api.get<Array<{ id: string; name: string }>>('/teams').catch(() => []);
  const q = { storeId: session.storeId, teamId: teamId.value || undefined, from: new Date(Date.now() - props.days * 86400_000).toISOString() };
  [r.value, comments.value] = await Promise.all([api.get('/reports/team', q), api.get('/reports/csat-comments', q)]);
}
onMounted(load);
watch(() => [props.days, teamId.value], load);

function dur(min: number | null) {
  if (min === null) return '—';
  if (min < 60) return t('{n} min', { n: min });
  if (min < 1440) return t('{n} h', { n: Math.round((min / 60) * 10) / 10 });
  return t('{n} d', { n: Math.round((min / 1440) * 10) / 10 });
}
const maxDay = computed(() => Math.max(1, ...(r.value?.daily ?? []).map((d: any) => d.created)));
</script>

<template>
  <div v-if="r">
    <div v-if="teams.length" class="row" style="margin-bottom: 10px">
      <el-select v-model="teamId" clearable :placeholder="t('All teams')" size="small" style="width: 200px">
        <el-option v-for="tm in teams" :key="tm.id" :label="tm.name" :value="tm.id" />
      </el-select>
    </div>
    <div class="tiles">
      <div class="card tile"><div class="muted small">{{ t('New conversations') }}</div><div class="big">{{ r.conversations.created }}</div></div>
      <div class="card tile"><div class="muted small">{{ t('Resolved') }}</div><div class="big">{{ r.conversations.resolved }}</div></div>
      <div class="card tile"><div class="muted small">{{ t('Median first response') }}</div><div class="big">{{ dur(r.conversations.medianFirstResponseMinutes) }}</div></div>
      <div class="card tile"><div class="muted small">{{ t('Median resolution') }}</div><div class="big">{{ dur(r.conversations.medianResolutionMinutes) }}</div></div>
      <div class="card tile"><div class="muted small">{{ t('SLA overdue') }}</div><div class="big">{{ r.conversations.slaBreached }}</div></div>
      <div class="card tile"><div class="muted small">{{ t('First answered by AI') }}</div><div class="big">{{ r.conversations.aiFirstResponseRate }}%</div></div>
      <div class="card tile"><div class="muted small">CSAT</div><div class="big">{{ r.csat.average ?? '—' }}<span class="muted small"> / 5 · {{ r.csat.responses }}/{{ r.csat.sent }}</span></div></div>
    </div>
    <div class="two">
      <div class="card">
        <h3>{{ t('Conversations per day') }}</h3>
        <div v-if="!r.daily.length" class="muted">{{ t('None') }}</div>
        <div v-for="d in r.daily" :key="d.day" class="bar-row">
          <span class="day small muted">{{ d.day.slice(5) }}</span>
          <div class="bar-track"><div class="bar" :style="{ width: `${(d.created / maxDay) * 100}%` }" /></div>
          <span class="small val">{{ d.created }} / {{ d.resolved }}</span>
        </div>
      </div>
      <div v-if="teams.length && !teamId" class="card">
        <h3>{{ t('By team') }}</h3>
        <div v-for="tb in r.conversations.byTeam" :key="tb.teamId ?? '-'" class="bar-row">
          <span class="day small ellipsis" style="width: 110px">{{ teamName(tb.teamId) }}</span>
          <div class="bar-track"><div class="bar" :style="{ width: `${r.conversations.created ? (tb.created / r.conversations.created) * 100 : 0}%` }" /></div>
          <span class="small val">{{ tb.created }} / {{ tb.resolved }}</span>
        </div>
      </div>
      <div class="card">
        <h3>{{ t('Ratings') }}</h3>
        <div v-for="n in [5, 4, 3, 2, 1]" :key="n" class="bar-row">
          <span class="day small">{{ n }} ★</span>
          <div class="bar-track"><div class="bar alt" :style="{ width: `${r.csat.responses ? (r.csat.distribution[n] / r.csat.responses) * 100 : 0}%` }" /></div>
          <span class="small val">{{ r.csat.distribution[n] }}</span>
        </div>
        <p class="muted small">{{ t('Satisfied (4-5)') }}: {{ r.csat.satisfiedRate ?? '—' }}%</p>
      </div>
    </div>
    <div class="card" style="padding: 0; margin-bottom: 12px">
      <h3 style="padding: 12px 12px 0">{{ t('Agents') }}</h3>
      <el-table :data="r.agents">
        <el-table-column prop="name" :label="t('Name')" min-width="140" />
        <el-table-column prop="assigned" :label="t('Assigned')" width="90" />
        <el-table-column prop="resolved" :label="t('Resolved')" width="90" />
        <el-table-column prop="replies" :label="t('Replies')" width="90" />
        <el-table-column prop="aiAssistedReplies" :label="t('AI-assisted')" width="110" />
        <el-table-column :label="t('Median first response')" width="160"><template #default="{ row }">{{ dur(row.medianFirstResponseMinutes) }}</template></el-table-column>
        <el-table-column label="CSAT" width="110"><template #default="{ row }">{{ row.csat.average ?? '—' }} <span class="muted small">({{ row.csat.responses }})</span></template></el-table-column>
      </el-table>
    </div>
    <div class="card">
      <h3>{{ t('Customer comments') }}</h3>
      <div v-if="!comments.length" class="muted">{{ t('None') }}</div>
      <div v-for="(cm, i) in comments" :key="i" class="comment" @click="router.push(`/inbox/${cm.conversationId}`)">
        <b>{{ '★'.repeat(cm.rating) }}</b> <span class="muted small">#{{ cm.number }} · {{ cm.agent ?? '—' }} · {{ dateTime(cm.respondedAt) }}</span>
        <div v-if="cm.comment">{{ cm.comment }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; margin-bottom: 16px; }
.big { font-size: 24px; font-weight: 700; margin-top: 4px; }
.two { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-bottom: 12px; }
h3 { margin: 0 0 10px; font-size: 15px; }
.bar-row { display: flex; align-items: center; gap: 8px; margin: 3px 0; }
.day { width: 42px; }
.bar-track { flex: 1; height: 10px; background: var(--ch-surface-2); border-radius: 5px; overflow: hidden; }
.bar { height: 100%; background: var(--ch-brand); border-radius: 5px; }
.bar.alt { background: #e5a000; }
.val { width: 60px; text-align: right; }
.comment { padding: 8px 0; border-top: 1px solid var(--ch-border); cursor: pointer; font-size: 13px; }
</style>
