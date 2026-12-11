<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, type Page } from '../../api';
import { t } from '../../i18n';
import { dateTime } from '../../format';

const rows = ref<any[]>([]);
const total = ref(0);
const page = ref(1);
const action = ref('');
async function load() {
  const r = await api.get<Page<any>>('/audit', { page: page.value, pageSize: 30, action: action.value || undefined });
  rows.value = r.data;
  total.value = r.total;
}
onMounted(load);
</script>

<template>
  <div>
    <div class="row" style="margin-bottom: 16px">
      <h1 class="grow" style="margin: 0">{{ t('Audit log') }}</h1>
      <el-input v-model="action" size="small" clearable :placeholder="t('Action prefix, e.g. ai.')" style="width: 220px" @change="page = 1; load()" />
    </div>
    <el-table :data="rows" class="card" style="padding: 0">
      <el-table-column :label="t('Time')" width="170"><template #default="{ row }">{{ dateTime(row.createdAt) }}</template></el-table-column>
      <el-table-column :label="t('Who')" width="150"><template #default="{ row }">{{ row.actor.name }}</template></el-table-column>
      <el-table-column prop="action" :label="t('Action')" width="200" />
      <el-table-column :label="t('Target')" width="200"><template #default="{ row }">{{ row.entityType }} {{ row.entityId }}</template></el-table-column>
      <el-table-column :label="t('Details')"><template #default="{ row }"><code class="small">{{ row.changes ? JSON.stringify(row.changes).slice(0, 200) : '' }}</code></template></el-table-column>
    </el-table>
    <div class="row" style="justify-content: flex-end; padding: 10px">
      <el-pagination v-model:current-page="page" layout="prev, pager, next, total" :total="total" :page-size="30" @current-change="load" />
    </div>
  </div>
</template>
