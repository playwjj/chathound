<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api, errorText } from '../../api';
import { session } from '../../session';
import { t } from '../../i18n';

const router = useRouter();
const data = ref<any>(null);

onMounted(async () => {
  try {
    data.value = await api.get(`/stores/${session.storeId}/ai-trust`);
  } catch (e) {
    ElMessage.error(errorText(e));
  }
});

const tierText: Record<string, string> = {
  A: 'Auto-reply: factual questions answered from real order data or the knowledge base, with sources cited. Anything unverifiable goes to a human.',
  B: 'Draft: the AI writes the reply, an agent reviews and sends it.',
  C: 'Never automatic: money, promises and complaints are draft-only. Sending always needs a person — this cannot be changed.',
};
const when = (v: string) => new Date(v).toLocaleString();
</script>

<template>
  <div v-if="data" style="max-width: 820px">
    <h1>{{ t('AI trust centre') }}</h1>
    <p class="muted">{{ t('Exactly what the AI may do on its own, what it did recently, and where to check every automatic reply. The tier list is fixed by ChatHound: you can switch tier A items off or make it stricter, never widen it.') }}</p>

    <div class="card block">
      <h3>{{ t('Current switches') }}</h3>
      <div class="row wrap">
        <el-tag :type="data.settings.enabled ? 'success' : 'info'">{{ t('AI') }}: {{ data.settings.enabled ? t('On') : t('Off') }}</el-tag>
        <el-tag :type="data.settings.autoReply ? 'warning' : 'success'">{{ t('Tier A auto-replies') }}: {{ data.settings.autoReply ? t('On') : t('Off') }}</el-tag>
        <el-tag :type="data.settings.drafts ? 'success' : 'info'">{{ t('Drafts for agents') }}: {{ data.settings.drafts ? t('On') : t('Off') }}</el-tag>
        <el-tag type="info">{{ t('Minimum classification confidence') }}: {{ Math.round(data.settings.minConfidence * 100) }}%</el-tag>
        <el-tag :type="data.settings.shareOrderData ? 'info' : 'success'">{{ t('Order data sent to the model') }}: {{ data.settings.shareOrderData ? t('Yes') : t('No') }}</el-tag>
        <el-tag type="info">{{ t('Shipment status') }}: {{ data.settings.shipmentProvider === '17track' ? '17TRACK' : data.settings.shipmentProvider === 'aftership' ? 'AfterShip' : t('Off') }}</el-tag>
      </div>
      <p class="muted small">{{ t('Change these in Settings → AI.') }}</p>
      <p v-if="data.settings.shipmentProvider" class="muted small">{{ t('Shipment status: only tracking numbers and carrier names are sent to the tracking service, with your own key; the AI sees the parcel status it returns. Set in Settings → Store connections.') }}</p>
    </div>

    <div v-for="tier in data.tiers" :key="tier.tier" class="card block">
      <h3><span class="pill" :class="tier.tier.toLowerCase()">{{ tier.tier }}</span> {{ t(tierText[tier.tier]!) }}</h3>
      <ul class="intents">
        <li v-for="i in tier.intents" :key="i.name">
          <b>{{ t(`intent.${i.name}`) }}</b>
          <span class="muted"> — {{ i.description }}</span>
          <el-tag v-if="i.disabled" size="small" type="info">{{ t('switched off') }}</el-tag>
        </li>
      </ul>
    </div>

    <div class="card block">
      <h3>{{ t('What the AI did in the last 30 days') }}</h3>
      <div class="stats">
        <div><b>{{ data.stats.counts.autoSent }}</b><span>{{ t('sent automatically') }}</span></div>
        <div><b>{{ data.stats.counts.drafts }}</b><span>{{ t('drafts written') }}</span></div>
        <div><b>{{ data.stats.counts.sentAsIs }}</b><span>{{ t('drafts sent unchanged') }}</span></div>
        <div><b>{{ data.stats.counts.edited }}</b><span>{{ t('drafts edited before sending') }}</span></div>
        <div><b>{{ data.stats.counts.handoffs }}</b><span>{{ t('handed to a human') }}</span></div>
        <div><b>{{ data.stats.counts.errors }}</b><span>{{ t('provider errors') }}</span></div>
      </div>
    </div>

    <div class="card block">
      <h3>{{ t('Recent automatic replies') }}</h3>
      <el-empty v-if="!data.stats.recentAutoSent.length" :description="t('None yet.')" />
      <div v-for="r in data.stats.recentAutoSent" :key="r.id" class="run">
        <div class="row">
          <el-tag size="small">{{ t(`intent.${r.intent}`) }}</el-tag>
          <span class="muted small">{{ when(r.createdAt) }}</span>
          <span class="grow" />
          <el-button v-if="r.conversationId" size="small" text type="primary" @click="router.push(`/inbox/${r.conversationId}`)">{{ t('Open conversation') }}</el-button>
        </div>
        <p class="excerpt">{{ r.excerpt }}</p>
        <p v-if="r.citations?.length" class="muted small">{{ t('Sources') }}: {{ r.citations.join(', ') }}</p>
      </div>
    </div>

    <div v-if="data.stats.recentHandoffs.length" class="card block">
      <h3>{{ t('Recently handed to a human') }}</h3>
      <div v-for="r in data.stats.recentHandoffs" :key="r.id" class="run">
        <div class="row">
          <el-tag size="small" type="warning">{{ t(`intent.${r.intent}`) }}</el-tag>
          <span class="muted small">{{ when(r.createdAt) }}</span>
          <span class="grow" />
          <el-button v-if="r.conversationId" size="small" text type="primary" @click="router.push(`/inbox/${r.conversationId}`)">{{ t('Open conversation') }}</el-button>
        </div>
        <p v-if="r.error" class="muted small">{{ r.error }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.block { margin-bottom: 14px; display: flex; flex-direction: column; gap: 8px; }
h3 { margin: 0 0 4px; font-size: 15px; line-height: 1.5; }
.wrap { flex-wrap: wrap; gap: 8px; }
.intents { margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.9; }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
.stats div { display: flex; flex-direction: column; }
.stats b { font-size: 24px; }
.stats span { color: var(--ch-muted); font-size: 12px; }
.run { border-top: 1px solid var(--ch-border); padding: 8px 0; }
.run:first-of-type { border-top: 0; }
.excerpt { margin: 4px 0; font-size: 13px; white-space: pre-wrap; }
</style>
