<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, errorText } from '../../api';
import { t } from '../../i18n';

const hooks = ref<any[]>([]);
const events = ref<string[]>([]);
const adding = ref(false);
const created = ref<string | null>(null);
const f = reactive({ url: '', events: [] as string[] });

async function load() {
  [hooks.value, events.value] = await Promise.all([api.get('/webhooks'), api.get('/webhooks/events')]);
}
onMounted(load);
async function add() {
  try {
    created.value = (await api.post('/webhooks', f)).signingSecret;
    adding.value = false;
    f.url = '';
    f.events = [];
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function toggle(h: any) {
  await api.patch(`/webhooks/${h.id}`, { isActive: !h.isActive });
  await load();
}
async function test(h: any) {
  const r = await api.post(`/webhooks/${h.id}/test`);
  if (r.ok) ElMessage.success(t('Delivered: HTTP {status}', { status: r.status }));
  else ElMessage.error(r.error ?? `HTTP ${r.status}`);
}
async function remove(h: any) {
  await ElMessageBox.confirm(t('Delete "{title}"?', { title: h.url }), { type: 'warning' });
  await api.del(`/webhooks/${h.id}`);
  await load();
}
</script>

<template>
  <div>
    <div class="row" style="margin-bottom: 8px">
      <h1 class="grow" style="margin: 0">{{ t('Webhooks') }}</h1>
      <el-button type="primary" @click="adding = true">{{ t('New webhook') }}</el-button>
    </div>
    <p class="muted">{{ t('POST JSON to your URL when things happen. Verify X-ChatHound-Signature = sha256=HMAC(secret, timestamp + "." + body).') }}</p>
    <el-alert v-if="created" type="success" style="margin-bottom: 12px" @close="created = null">
      <template #title>{{ t('Signing secret (shown once):') }} <code>{{ created }}</code></template>
    </el-alert>
    <el-table :data="hooks" class="card" style="padding: 0">
      <el-table-column prop="url" label="URL" min-width="240" />
      <el-table-column :label="t('Events')" min-width="220"><template #default="{ row }">{{ row.events.join(', ') }}</template></el-table-column>
      <el-table-column :label="t('Active')" width="80"><template #default="{ row }"><el-switch :model-value="row.isActive" size="small" @change="toggle(row)" /></template></el-table-column>
      <el-table-column width="150">
        <template #default="{ row }">
          <el-button text size="small" @click="test(row)">{{ t('Test') }}</el-button>
          <el-button text size="small" type="danger" @click="remove(row)">{{ t('Delete') }}</el-button>
        </template>
      </el-table-column>
    </el-table>
    <el-dialog v-model="adding" :title="t('New webhook')" width="520px">
      <el-form label-position="top">
        <el-form-item label="URL"><el-input v-model="f.url" placeholder="https://example.com/hooks/chathound" /></el-form-item>
        <el-form-item :label="t('Events')">
          <el-checkbox-group v-model="f.events" style="display: flex; flex-direction: column"><el-checkbox v-for="e in events" :key="e" :value="e">{{ e }}</el-checkbox></el-checkbox-group>
        </el-form-item>
      </el-form>
      <template #footer><el-button @click="adding = false">{{ t('Cancel') }}</el-button><el-button type="primary" @click="add">{{ t('Create') }}</el-button></template>
    </el-dialog>
  </div>
</template>
