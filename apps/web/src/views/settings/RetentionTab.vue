<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api, errorText } from '../../api';
import { t } from '../../i18n';

type Key = 'conversationsDays' | 'aiDetailsDays' | 'auditDays';
const ROWS: Array<{ key: Key; title: string; help: string; min: number; suggest: number }> = [
  { key: 'conversationsDays', title: 'Resolved conversations', help: 'Delete resolved conversations, with their messages, attachments and AI runs, this many days after the last message. Open, pending and snoozed ones are never deleted.', min: 30, suggest: 730 },
  { key: 'aiDetailsDays', title: 'AI run details', help: 'Clear what was sent to and returned by the model (context, tool calls, drafts). Tokens and cost stay for reports.', min: 7, suggest: 90 },
  { key: 'auditDays', title: 'Audit log', help: 'Delete audit log entries older than this.', min: 90, suggest: 365 },
];
const form = reactive<Record<Key, { keep: boolean; days: number }>>({
  conversationsDays: { keep: true, days: 730 },
  aiDetailsDays: { keep: true, days: 90 },
  auditDays: { keep: true, days: 365 },
});
const saving = ref(false);

onMounted(async () => {
  const r = (await api.get<{ retention: Record<Key, number | null> }>('/settings')).retention;
  for (const row of ROWS) {
    const v = r?.[row.key];
    form[row.key] = { keep: v == null, days: v ?? row.suggest };
  }
});
async function save() {
  saving.value = true;
  try {
    const retention = Object.fromEntries(ROWS.map((r) => [r.key, form[r.key].keep ? null : form[r.key].days]));
    await api.patch('/settings', { retention });
    ElMessage.success(t('Saved'));
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div style="max-width: 720px">
    <h2>{{ t('Data retention') }}</h2>
    <p class="muted">{{ t('How long ChatHound keeps data. Applied once a day; deleted data cannot be recovered, so keep backups if you need them.') }}</p>
    <div v-for="row in ROWS" :key="row.key" class="card ret">
      <div class="grow">
        <b>{{ t(row.title) }}</b>
        <div class="muted small">{{ t(row.help) }}</div>
      </div>
      <div class="ctl">
        <el-radio-group v-model="form[row.key].keep" size="small">
          <el-radio-button :value="true">{{ t('Keep forever') }}</el-radio-button>
          <el-radio-button :value="false">{{ t('Limit') }}</el-radio-button>
        </el-radio-group>
        <div v-if="!form[row.key].keep" class="days">
          <el-input-number v-model="form[row.key].days" :min="row.min" :max="36500" size="small" controls-position="right" />
          <span class="muted small">{{ t('days') }}</span>
        </div>
      </div>
    </div>
    <el-button type="primary" :loading="saving" @click="save">{{ t('Save') }}</el-button>
  </div>
</template>

<style scoped>
.ret { display: flex; gap: 16px; align-items: flex-start; margin-bottom: 12px; }
.ctl { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; flex: none; }
.days { display: flex; align-items: center; gap: 6px; }
@media (max-width: 640px) { .ret { flex-direction: column; } .ctl { align-items: flex-start; } }
</style>
