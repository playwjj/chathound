<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, type Page } from '../api';
import { session } from '../session';
import { t } from '../i18n';
import { dateTime, usd } from '../format';
import AiRunDrawer from '../components/AiRunDrawer.vue';
import TeamReport from './TeamReport.vue';
import AiQualityReport from './AiQualityReport.vue';
import LiveReport from './LiveReport.vue';

const tab = ref<'live' | 'team' | 'ai' | 'quality'>('team');
function exportCsv() {
  const q = new URLSearchParams({ from: new Date(Date.now() - days.value * 86400_000).toISOString(), ...(session.storeId && { storeId: session.storeId }) });
  window.location.href = `/v1/reports/${tab.value === 'team' ? 'team.csv' : 'ai-runs.csv'}?${q}`;
}

const days = ref(30);
const usage = ref<any>(null);
const runs = ref<any[]>([]);
const runsTotal = ref(0);
const runsPage = ref(1);
const disposition = ref('');
const runId = ref<string | null>(null);

async function load() {
  usage.value = await api.get('/reports/ai-usage', { storeId: session.storeId, from: new Date(Date.now() - days.value * 86400_000).toISOString() });
  await loadRuns();
}
async function loadRuns() {
  const r = await api.get<Page<any>>('/ai-runs', { storeId: session.storeId, page: runsPage.value, pageSize: 20, disposition: disposition.value || undefined });
  runs.value = r.data;
  runsTotal.value = r.total;
}
onMounted(load);
const maxCost = computed(() => Math.max(0.000001, ...(usage.value?.daily ?? []).map((d: any) => d.cost)));
const maxTokens = computed(() => Math.max(1, ...(usage.value?.daily ?? []).map((d: any) => d.promptTokens + d.completionTokens)));
</script>

<template>
  <div class="page">
    <div class="row" style="margin-bottom: 16px">
      <h1 style="margin: 0">{{ t('Reports') }}</h1>
      <el-radio-group v-model="tab" size="small" style="margin-left: 16px">
        <el-radio-button value="live">{{ t('Live') }}</el-radio-button>
        <el-radio-button value="team">{{ t('Team & satisfaction') }}</el-radio-button>
        <el-radio-button value="ai">{{ t('AI usage & audit') }}</el-radio-button>
        <el-radio-button value="quality">{{ t('AI quality') }}</el-radio-button>
      </el-radio-group>
      <span class="grow" />
      <el-button v-if="tab === 'team' || tab === 'ai'" size="small" style="margin-right: 8px" @click="exportCsv">{{ t('Export CSV') }}</el-button>
      <el-radio-group v-if="tab !== 'live'" v-model="days" size="small" @change="load">
        <el-radio-button :value="7">7 {{ t('days') }}</el-radio-button>
        <el-radio-button :value="30">30 {{ t('days') }}</el-radio-button>
        <el-radio-button :value="90">90 {{ t('days') }}</el-radio-button>
      </el-radio-group>
    </div>
    <LiveReport v-if="tab === 'live'" />
    <TeamReport v-if="tab === 'team'" :days="days" />
    <AiQualityReport v-if="tab === 'quality'" :days="days" />
    <template v-if="tab === 'ai' && usage">
      <div class="tiles">
        <div class="card tile"><div class="muted small">{{ t('Estimated cost') }}</div><div class="big">{{ usd(usage.totals.cost) }}</div></div>
        <div class="card tile"><div class="muted small">{{ t('Tokens') }}</div><div class="big">{{ (usage.totals.prompt + usage.totals.completion).toLocaleString() }}</div></div>
        <div class="card tile"><div class="muted small">{{ t('AI replies') }}</div><div class="big">{{ usage.replies.total }}</div></div>
        <div class="card tile"><div class="muted small">{{ t('Auto-resolved') }}</div><div class="big">{{ usage.replies.autoResolvedRate }}%</div></div>
        <div class="card tile"><div class="muted small">{{ t('Drafts sent unchanged') }}</div><div class="big">{{ usage.replies.draftAcceptedRate }}%</div></div>
      </div>
      <div class="two">
        <div class="card">
          <h3>{{ t('Daily cost') }}</h3>
          <div v-if="!usage.daily.length" class="muted">{{ t('No AI activity in this period') }}</div>
          <div v-for="d in usage.daily" :key="d.day" class="bar-row">
            <span class="day small muted">{{ d.day.slice(5) }}</span>
            <div class="bar-track"><div class="bar" :style="{ width: `${(d.cost / maxCost) * 100}%` }" /></div>
            <span class="small val">{{ usd(d.cost) }}</span>
          </div>
        </div>
        <div class="card">
          <h3>{{ t('Daily tokens') }}</h3>
          <div v-for="d in usage.daily" :key="d.day" class="bar-row">
            <span class="day small muted">{{ d.day.slice(5) }}</span>
            <div class="bar-track"><div class="bar alt" :style="{ width: `${((d.promptTokens + d.completionTokens) / maxTokens) * 100}%` }" /></div>
            <span class="small val">{{ (d.promptTokens + d.completionTokens).toLocaleString() }}</span>
          </div>
        </div>
      </div>
      <div class="two">
        <div class="card">
          <h3>{{ t('Reply outcomes') }}</h3>
          <div v-for="(n, k) in usage.replies.dispositions" :key="k" class="kv"><span>{{ t(`disposition.${k}`) }}</span><b>{{ n }}</b></div>
        </div>
        <div class="card">
          <h3>{{ t('Intents') }}</h3>
          <div v-for="i in usage.byIntent" :key="`${i.intent}${i.tier}`" class="kv">
            <span>{{ i.intent ? t(`intent.${i.intent}`) : '—' }} <span v-if="i.tier" class="pill" :class="i.tier.toLowerCase()">{{ i.tier }}</span></span><b>{{ i.count }}</b>
          </div>
        </div>
        <div class="card">
          <h3>{{ t('By model') }}</h3>
          <div v-for="m in usage.byModel" :key="m.model" class="kv"><span>{{ m.model }}</span><b>{{ usd(m.cost) }}</b></div>
        </div>
      </div>
    </template>
    <div v-if="tab === 'ai'" class="card" style="margin-top: 16px; padding: 0">
      <div class="row" style="padding: 12px">
        <h3 class="grow" style="margin: 0">{{ t('AI runs') }}</h3>
        <el-select v-model="disposition" size="small" clearable :placeholder="t('All outcomes')" style="width: 180px" @change="runsPage = 1; loadRuns()">
          <el-option v-for="d in ['auto_sent', 'draft', 'sent_as_is', 'edited', 'discarded', 'handoff', 'error']" :key="d" :label="t(`disposition.${d}`)" :value="d" />
        </el-select>
      </div>
      <el-table :data="runs" @row-click="(r: any) => (runId = r.id)">
        <el-table-column :label="t('Time')" width="170"><template #default="{ row }">{{ dateTime(row.createdAt) }}</template></el-table-column>
        <el-table-column prop="purpose" :label="t('Purpose')" width="100" />
        <el-table-column :label="t('Intent')" min-width="140"><template #default="{ row }">{{ row.intent ? t(`intent.${row.intent}`) : '' }} <span v-if="row.tier" class="pill" :class="row.tier.toLowerCase()">{{ row.tier }}</span></template></el-table-column>
        <el-table-column :label="t('Outcome')" width="130"><template #default="{ row }">{{ t(`disposition.${row.disposition}`) }}</template></el-table-column>
        <el-table-column prop="model" :label="t('Model')" min-width="120" />
        <el-table-column :label="t('Cost')" width="90"><template #default="{ row }">{{ usd(row.cost) }}</template></el-table-column>
      </el-table>
      <div class="row" style="justify-content: flex-end; padding: 10px">
        <el-pagination v-model:current-page="runsPage" layout="prev, pager, next, total" :total="runsTotal" :page-size="20" @current-change="loadRuns" />
      </div>
    </div>
    <AiRunDrawer :id="runId" @close="runId = null" />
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
.bar.alt { background: #22a06b; }
.val { width: 80px; text-align: right; }
.kv { display: flex; justify-content: space-between; padding: 4px 0; border-bottom: 1px solid var(--ch-border); font-size: 13px; }
:deep(.el-table__row) { cursor: pointer; }
</style>
