<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { useRouter } from 'vue-router';
import { api, errorText } from '../../api';
import { can, session } from '../../session';
import { t } from '../../i18n';

interface HelpSettings {
  enabled: boolean;
  slug: string | null;
  title: string;
  displayTitle: string;
  intro: string;
  color: string;
  contactUrl: string;
  url: string | null;
  publishedArticles: number;
}
const router = useRouter();
const current = ref<HelpSettings | null>(null);
const form = reactive({ enabled: false, slug: '', title: '', intro: '', color: '#4f46e5', contactUrl: '' });
const saving = ref(false);
const report = ref<any>(null);

function suggestSlug() {
  const name = session.stores.find((s) => s.id === session.storeId)?.name ?? '';
  const s = name.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return s.length >= 3 ? s : '';
}

async function load() {
  if (!session.storeId) return;
  const s = await api.get<HelpSettings>('/help-center', { storeId: session.storeId });
  current.value = s;
  Object.assign(form, { enabled: s.enabled, slug: s.slug ?? suggestSlug(), title: s.title, intro: s.intro, color: s.color, contactUrl: s.contactUrl });
  if (can('reports.read')) report.value = await api.get('/help-center/report', { storeId: session.storeId }).catch(() => null);
}
onMounted(load);
watch(() => session.storeId, load);

async function save() {
  saving.value = true;
  try {
    current.value = await api.put<HelpSettings>(`/help-center?storeId=${encodeURIComponent(session.storeId)}`, { ...form, slug: form.slug.trim().toLowerCase() });
    ElMessage.success(t('Saved'));
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    saving.value = false;
  }
}
const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);
</script>

<template>
  <div style="max-width: 820px">
    <h2>{{ t('Help center') }}</h2>
    <p class="muted">{{ t('A public page with the articles you publish from the knowledge base, so customers find answers without writing in. The chat widget suggests the same articles.') }}</p>

    <div v-if="current" class="card">
      <el-form label-position="top">
        <el-form-item>
          <el-switch v-model="form.enabled" :active-text="t('Help center is public')" />
        </el-form-item>
        <el-form-item :label="t('Address')">
          <el-input v-model="form.slug" :placeholder="t('your-shop')">
            <template #prepend>/help/</template>
          </el-input>
        </el-form-item>
        <div class="row" style="gap: 12px">
          <el-form-item :label="t('Title')" class="grow"><el-input v-model="form.title" :placeholder="current.displayTitle" maxlength="120" /></el-form-item>
          <el-form-item :label="t('Color')"><el-color-picker v-model="form.color" /></el-form-item>
        </div>
        <el-form-item :label="t('Introduction')"><el-input v-model="form.intro" maxlength="500" :placeholder="t('e.g. Answers about orders, shipping and returns')" /></el-form-item>
        <el-form-item :label="t('Contact link (optional)')"><el-input v-model="form.contactUrl" placeholder="https://" /></el-form-item>
      </el-form>
      <div class="row">
        <el-button type="primary" :loading="saving" @click="save">{{ t('Save') }}</el-button>
        <a v-if="current.url" :href="current.url" target="_blank" rel="noopener" style="margin-left: 12px">{{ current.url }} ↗</a>
        <span class="grow" />
        <span class="muted small">{{ t('{n} published articles', { n: current.publishedArticles }) }}</span>
        <el-button text size="small" @click="router.push('/knowledge')">{{ t('Manage articles') }}</el-button>
      </div>
      <el-alert v-if="!current.publishedArticles" type="info" :closable="false" show-icon style="margin-top: 12px"
        :title="t('No published articles yet: open an article in the knowledge base and tick “Publish to the help center”.')" />
    </div>

    <div v-if="report" class="card" style="margin-top: 16px">
      <h3 style="margin-top: 0">{{ t('Last 30 days') }}</h3>
      <div class="stats">
        <div><b>{{ report.totals.views }}</b><span class="muted small">{{ t('Article views') }}</span></div>
        <div><b>{{ report.totals.searches }}</b><span class="muted small">{{ t('Searches') }}</span></div>
        <div><b>{{ report.totals.deflections }}</b><span class="muted small">{{ t('Chats avoided') }}</span></div>
        <div><b>{{ report.totals.helpful }} / {{ report.totals.unhelpful }}</b><span class="muted small">{{ t('Helpful / not helpful') }}</span></div>
      </div>
      <el-table v-if="report.articles.length" :data="report.articles" size="small" style="margin-top: 12px">
        <el-table-column prop="title" :label="t('Article')" min-width="220" />
        <el-table-column prop="views" :label="t('Article views')" width="80" />
        <el-table-column prop="deflections" :label="t('Chats avoided')" width="120" />
        <el-table-column :label="t('Helpful')" width="90"><template #default="{ row }">{{ pct(row.helpfulRate) }}</template></el-table-column>
      </el-table>
      <p class="muted small" style="margin-bottom: 0">{{ t('“Chats avoided” counts visitors who answered “yes, this solved it” on an article in the chat widget.') }}</p>
    </div>
    <div v-if="report" class="card misses" style="margin-top: 16px">
      <h3 style="margin-top: 0">{{ t('Searches with no results') }}</h3>
      <p class="muted small">{{ t('What visitors looked for on the help center and did not find (last 30 days). Only the words are kept; terms that look like an email address or an order number are dropped.') }}</p>
      <div v-if="!report.misses?.length" class="muted small">{{ t('None in this period.') }}</div>
      <div v-for="m in report.misses" :key="m.storeId + m.term" class="miss">
        <span class="grow">{{ m.term }}</span>
        <span class="muted small">{{ t('{n} times', { n: m.searches }) }}</span>
        <el-button v-if="can('kb.write')" size="small" type="primary" plain @click="router.push({ path: '/knowledge', query: { new: '1', title: m.term } })">{{ t('Write an article') }}</el-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.miss { display: flex; gap: 10px; align-items: center; padding: 6px 0; border-top: 1px solid var(--el-border-color-lighter); }
.stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
.stats > div { display: flex; flex-direction: column; gap: 2px; }
.stats b { font-size: 22px; }
@media (max-width: 700px) { .stats { grid-template-columns: repeat(2, 1fr); } }
</style>
