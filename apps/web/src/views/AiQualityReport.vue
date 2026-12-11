<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';
import { can, session } from '../session';
import { t } from '../i18n';
import { timeAgo } from '../format';

const props = defineProps<{ days: number }>();
const router = useRouter();
const r = ref<any>(null);
async function load() {
  r.value = await api.get('/reports/ai-quality', { storeId: session.storeId, from: new Date(Date.now() - props.days * 86400_000).toISOString() });
}
onMounted(load);
watch(() => props.days, load);
function writeArticle(question: string) {
  router.push({ path: '/knowledge', query: { new: '1', title: question.slice(0, 120) } });
}
const readyType = (s: string) => (s === 'ready' ? 'success' : s === 'not_ready' ? 'danger' : 'info');
</script>

<template>
  <div v-if="r">
    <div class="card" style="padding: 0; margin-bottom: 12px">
      <div style="padding: 12px 12px 0">
        <h3 style="margin: 0">{{ t('Draft quality by intent') }}</h3>
        <p class="muted small">{{ t('Tier A auto-replies are suggested when at least {n} drafts were reviewed and {p}% or more were sent unchanged.', { n: r.thresholds.minReviewed, p: r.thresholds.minAcceptance }) }}</p>
      </div>
      <el-table :data="r.intents">
        <el-table-column :label="t('Intent')" min-width="150"><template #default="{ row }">{{ row.intent === 'unclassified' ? t('Unclassified') : t(`intent.${row.intent}`) }}</template></el-table-column>
        <el-table-column prop="total" :label="t('AI replies')" width="90" />
        <el-table-column prop="autoSent" :label="t('disposition.auto_sent')" width="110" />
        <el-table-column prop="sentAsIs" :label="t('disposition.sent_as_is')" width="120" />
        <el-table-column prop="edited" :label="t('disposition.edited')" width="120" />
        <el-table-column prop="discarded" :label="t('disposition.discarded')" width="110" />
        <el-table-column prop="handoff" :label="t('disposition.handoff')" width="100" />
        <el-table-column :label="t('Sent unchanged')" width="110"><template #default="{ row }">{{ row.acceptanceRate === null ? '—' : `${row.acceptanceRate}%` }}</template></el-table-column>
        <el-table-column :label="t('Auto-reply readiness')" width="150">
          <template #default="{ row }"><el-tag v-if="row.autoReplyReadiness" size="small" :type="readyType(row.autoReplyReadiness)">{{ t(`readiness.${row.autoReplyReadiness}`) }}</el-tag></template>
        </el-table-column>
      </el-table>
    </div>
    <div class="card">
      <h3 style="margin-top: 0">{{ t('Knowledge gaps') }}</h3>
      <p class="muted small">{{ t('Questions the AI could not answer from the knowledge base. Writing an article for the frequent ones lets the AI answer them next time.') }}</p>
      <div v-if="!r.gaps.length" class="muted">{{ t('No gaps found in this period.') }}</div>
      <div v-for="(g, i) in r.gaps" :key="i" class="gap">
        <div class="grow">
          <div>{{ g.question }}</div>
          <div class="small muted">{{ t('{n} times', { n: g.count }) }} · {{ g.intent ? t(`intent.${g.intent}`) : '—' }} · {{ timeAgo(g.lastAt) }}</div>
        </div>
        <el-button v-if="g.conversationId" size="small" text @click="router.push(`/inbox/${g.conversationId}`)">{{ t('Conversation') }}</el-button>
        <el-button v-if="can('kb.write')" size="small" type="primary" plain @click="writeArticle(g.question)">{{ t('Write an article') }}</el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
h3 { font-size: 15px; }
.gap { display: flex; gap: 8px; align-items: center; padding: 8px 0; border-top: 1px solid var(--ch-border); }
</style>
