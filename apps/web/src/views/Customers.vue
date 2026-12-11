<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Search } from '@element-plus/icons-vue';
import { api, type Page } from '../api';
import { session } from '../session';
import { t } from '../i18n';
import { dateTime, money, timeAgo } from '../format';

const router = useRouter();
const route = useRoute();
const q = ref('');
const page = ref(1);
const rows = ref<any[]>([]);
const total = ref(0);
const loading = ref(false);
const detail = ref<any>(null);

async function load() {
  loading.value = true;
  try {
    const r = await api.get<Page<any>>('/customers', { storeId: session.storeId, q: q.value || undefined, page: page.value, pageSize: 25 });
    rows.value = r.data;
    total.value = r.total;
  } finally {
    loading.value = false;
  }
}
let timer: ReturnType<typeof setTimeout> | undefined;
watch(q, () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    page.value = 1;
    void load();
  }, 300);
});
onMounted(load);
async function openRow(row: any) {
  detail.value = await api.get(`/customers/${row.id}`);
}
// Deep link (?open=<id>), e.g. from the command palette.
watch(
  () => route.query.open,
  (id) => {
    if (typeof id !== 'string' || !id) return;
    void openRow({ id });
    void router.replace({ query: {} });
  },
  { immediate: true },
);
</script>

<template>
  <div class="page">
    <div class="row" style="margin-bottom: 16px">
      <h1 class="grow" style="margin: 0">{{ t('Customers') }}</h1>
      <el-input v-model="q" :prefix-icon="Search" :placeholder="t('Name, email or phone')" clearable style="max-width: 280px" />
    </div>
    <div class="card" style="padding: 0">
      <el-table v-loading="loading" :data="rows" style="width: 100%" @row-click="openRow">
        <el-table-column :label="t('Name')" min-width="160"><template #default="{ row }">{{ row.name || t('Visitor') }}</template></el-table-column>
        <el-table-column prop="email" :label="t('Email')" min-width="200" />
        <el-table-column :label="t('Tags')" min-width="140"><template #default="{ row }"><el-tag v-for="tag in row.tags" :key="tag" size="small" style="margin-right: 4px">{{ tag }}</el-tag></template></el-table-column>
        <el-table-column :label="t('Updated')" width="120"><template #default="{ row }">{{ timeAgo(row.updatedAt) }}</template></el-table-column>
      </el-table>
      <div class="row" style="justify-content: flex-end; padding: 10px">
        <el-pagination v-model:current-page="page" layout="prev, pager, next, total" :total="total" :page-size="25" @current-change="load" />
      </div>
    </div>
    <el-drawer :model-value="!!detail" :title="detail?.name || detail?.email || t('Customer')" size="480px" @close="detail = null">
      <template v-if="detail">
        <p class="muted">{{ detail.email }} <el-tag v-if="detail.verified" size="small" type="success">{{ t('Verified') }}</el-tag></p>
        <h4>{{ t('Conversations') }}</h4>
        <div v-for="c in detail.conversations" :key="c.id" class="line" @click="router.push(`/inbox/${c.id}`)">
          <span class="grow ellipsis">#{{ c.number }} {{ c.subject }}</span><span class="pill">{{ t(`status.${c.status}`) }}</span>
        </div>
        <h4>{{ t('Orders') }}</h4>
        <div v-if="!detail.orders.length" class="muted small">{{ t('None') }}</div>
        <div v-for="o in detail.orders" :key="o.id" class="line">
          <b>{{ o.number }}</b><span class="grow muted small">{{ dateTime(o.placedAt) }}</span><span>{{ o.fulfillmentStatus }}</span><span>{{ money(o.total, o.currency) }}</span>
        </div>
      </template>
    </el-drawer>
  </div>
</template>

<style scoped>
.line { display: flex; gap: 10px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--ch-border); cursor: pointer; font-size: 13px; }
:deep(.el-table__row) { cursor: pointer; }
</style>
