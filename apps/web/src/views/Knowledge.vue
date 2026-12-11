<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Search, Plus } from '@element-plus/icons-vue';
import { api, errorText, type Page } from '../api';
import { can, session } from '../session';
import { t } from '../i18n';
import { timeAgo } from '../format';

const route = useRoute();
const router = useRouter();
const source = ref('');
const q = ref('');
const rows = ref<any[]>([]);
const total = ref(0);
const page = ref(1);
const mode = ref<'embedding' | 'keyword'>('keyword');
const unindexed = ref(0);
const editing = ref<any>(null);
const form = reactive({ title: '', body: '', isActive: true });
const testQ = ref('');
const testHits = ref<any[] | null>(null);

async function load() {
  const r = await api.get<Page<any>>('/kb/articles', { storeId: session.storeId, source: source.value || undefined, q: q.value || undefined, page: page.value, pageSize: 20 });
  rows.value = r.data;
  total.value = r.total;
}
onMounted(async () => {
  await load();
  // Opened from a knowledge gap: start an article for that question.
  if (typeof route.query.open === 'string') await openArticle(route.query.open);
  if (route.query.new) {
    edit();
    form.title = String(route.query.title ?? '');
    form.body = '';
    void router.replace({ query: {} });
  }
  const m = await api.get('/kb/mode', { storeId: session.storeId });
  mode.value = m.mode;
  unindexed.value = m.unindexed;
});
watch([source, q], () => {
  page.value = 1;
  void load();
});

async function openArticle(id: string) {
  edit(await api.get(`/kb/articles/${id}`));
  void router.replace({ query: {} });
}
watch(
  () => route.query.open,
  (id) => {
    if (typeof id === 'string' && id) void openArticle(id);
  },
);
function edit(row?: any) {
  editing.value = row ?? {};
  form.title = row?.title ?? '';
  form.body = row?.body ?? '';
  form.isActive = row?.isActive ?? true;
}
async function save() {
  try {
    if (editing.value.id) await api.patch(`/kb/articles/${editing.value.id}`, form);
    else await api.post('/kb/articles', { ...form, storeId: session.storeId });
    editing.value = null;
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function remove(row: any) {
  await ElMessageBox.confirm(t('Delete "{title}"?', { title: row.title }), { type: 'warning' });
  await api.del(`/kb/articles/${row.id}`);
  await load();
}
async function toggle(row: any) {
  await api.patch(`/kb/articles/${row.id}`, { isActive: !row.isActive });
  await load();
}
async function reindex() {
  await api.post('/kb/reindex', { storeId: session.storeId });
  ElMessage.success(t('Rebuilding the index in the background'));
}
async function test() {
  if (!testQ.value.trim()) return;
  testHits.value = (await api.get('/kb/search', { storeId: session.storeId, q: testQ.value })).hits;
}
</script>

<template>
  <div class="page">
    <div class="row" style="margin-bottom: 12px">
      <h1 class="grow" style="margin: 0">{{ t('Knowledge base') }}</h1>
      <el-button v-if="can('kb.write')" type="primary" :icon="Plus" @click="edit()">{{ t('New article') }}</el-button>
    </div>
    <el-alert v-if="mode === 'keyword'" type="info" :closable="false" show-icon style="margin-bottom: 12px"
      :title="t('Keyword search mode: configure an embedding model in Settings → AI for better retrieval. Everything still works, answers may be found less often.')" />
    <el-alert v-if="mode === 'embedding' && unindexed" type="warning" :closable="false" show-icon style="margin-bottom: 12px"
      :title="t('{n} entries are not indexed for semantic search yet; they are found by keywords meanwhile.', { n: unindexed })">
      <el-button v-if="can('kb.write')" size="small" @click="reindex">{{ t('Rebuild index') }}</el-button>
    </el-alert>
    <div class="layout">
      <div class="card grow" style="padding: 0">
        <div class="row" style="padding: 12px">
          <el-radio-group v-model="source" size="small">
            <el-radio-button value="">{{ t('All') }}</el-radio-button>
            <el-radio-button value="manual">{{ t('Policies & FAQ') }}</el-radio-button>
            <el-radio-button value="product">{{ t('Products') }}</el-radio-button>
            <el-radio-button value="reply">{{ t('Saved replies') }}</el-radio-button>
          </el-radio-group>
          <span class="grow" />
          <el-input v-model="q" :prefix-icon="Search" size="small" clearable style="max-width: 220px" :placeholder="t('Search')" />
        </div>
        <el-table :data="rows" @row-click="edit">
          <el-table-column prop="title" :label="t('Title')" min-width="220" />
          <el-table-column :label="t('Source')" width="120"><template #default="{ row }">{{ t(`source.${row.source}`) }}</template></el-table-column>
          <el-table-column :label="t('Active')" width="80">
            <template #default="{ row }"><el-switch :model-value="row.isActive" size="small" :disabled="!can('kb.write')" @click.stop @change="toggle(row)" /></template>
          </el-table-column>
          <el-table-column :label="t('Version')" width="80" prop="version" />
          <el-table-column :label="t('Updated')" width="110"><template #default="{ row }">{{ timeAgo(row.updatedAt) }}</template></el-table-column>
          <el-table-column width="70">
            <template #default="{ row }"><el-button v-if="can('kb.write')" text size="small" type="danger" @click.stop="remove(row)">{{ t('Delete') }}</el-button></template>
          </el-table-column>
        </el-table>
        <div class="row" style="justify-content: flex-end; padding: 10px">
          <el-pagination v-model:current-page="page" layout="prev, pager, next" :total="total" :page-size="20" @current-change="load" />
        </div>
      </div>
      <div class="card tester">
        <h3 style="margin-top: 0">{{ t('Test retrieval') }}</h3>
        <p class="muted small">{{ t('See what the AI would find for a customer question.') }}</p>
        <el-input v-model="testQ" :placeholder="t('e.g. how long do returns take?')" @keydown.enter="test" />
        <el-button style="margin-top: 8px" @click="test">{{ t('Search') }}</el-button>
        <div v-if="testHits" style="margin-top: 12px">
          <div v-if="!testHits.length" class="muted">{{ t('Nothing found') }}</div>
          <div v-for="h in testHits" :key="h.sourceId" class="hit">
            <div class="row"><b class="grow ellipsis">{{ h.title }}</b><span class="muted small">{{ h.score }}</span></div>
            <div class="small muted">{{ h.content.slice(0, 180) }}</div>
          </div>
        </div>
      </div>
    </div>
    <el-dialog :model-value="!!editing" :title="editing?.id ? t('Edit article') : t('New article')" width="720px" @close="editing = null">
      <el-form label-position="top">
        <el-form-item :label="t('Title')"><el-input v-model="form.title" /></el-form-item>
        <el-form-item :label="t('Content (Markdown)')"><el-input v-model="form.body" type="textarea" :rows="14" /></el-form-item>
        <el-form-item><el-checkbox v-model="form.isActive">{{ t('Active: the AI may use this article') }}</el-checkbox></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editing = null">{{ t('Cancel') }}</el-button>
        <el-button v-if="can('kb.write')" type="primary" @click="save">{{ t('Save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.layout { display: flex; gap: 16px; align-items: flex-start; }
.tester { width: 320px; flex-shrink: 0; }
.hit { border-top: 1px solid var(--ch-border); padding: 8px 0; }
:deep(.el-table__row) { cursor: pointer; }
@media (max-width: 900px) {
  .layout { flex-direction: column; }
  .tester { width: 100%; }
}
</style>
