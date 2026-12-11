<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, errorText } from '../../api';
import { t } from '../../i18n';
import { dateTime, timeAgo } from '../../format';

const tokens = ref<any[]>([]);
const perms = ref<Array<{ code: string; description: string }>>([]);
const adding = ref(false);
const created = ref<string | null>(null);
const f = reactive({ name: '', permissions: [] as string[] });

async function load() {
  [tokens.value, perms.value] = await Promise.all([api.get('/tokens'), api.get('/roles/permissions')]);
}
onMounted(load);
async function add() {
  try {
    created.value = (await api.post('/tokens', f)).token;
    adding.value = false;
    f.name = '';
    f.permissions = [];
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function revoke(tk: any) {
  await ElMessageBox.confirm(t('Revoke token "{name}"?', { name: tk.name }), { type: 'warning' });
  await api.del(`/tokens/${tk.id}`);
  await load();
}
</script>

<template>
  <div>
    <div class="row" style="margin-bottom: 8px">
      <h1 class="grow" style="margin: 0">{{ t('API tokens') }}</h1>
      <el-button type="primary" @click="adding = true">{{ t('New token') }}</el-button>
    </div>
    <p class="muted">{{ t('For integrations. API docs: ') }}<a href="/v1/docs" target="_blank">/v1/docs</a></p>
    <el-alert v-if="created" type="success" style="margin-bottom: 12px" @close="created = null">
      <template #title>{{ t('Token (shown once):') }} <code>{{ created }}</code></template>
    </el-alert>
    <el-table :data="tokens" class="card" style="padding: 0">
      <el-table-column prop="name" :label="t('Name')" />
      <el-table-column prop="prefix" :label="t('Prefix')" width="130" />
      <el-table-column :label="t('Permissions')" min-width="200"><template #default="{ row }">{{ row.permissions.join(', ') }}</template></el-table-column>
      <el-table-column :label="t('Last used')" width="120"><template #default="{ row }">{{ timeAgo(row.lastUsedAt) }}</template></el-table-column>
      <el-table-column width="130"><template #default="{ row }">
        <span v-if="row.revokedAt" class="muted small">{{ t('Revoked') }} {{ dateTime(row.revokedAt) }}</span>
        <el-button v-else text size="small" type="danger" @click="revoke(row)">{{ t('Revoke') }}</el-button>
      </template></el-table-column>
    </el-table>
    <el-dialog v-model="adding" :title="t('New token')" width="560px">
      <el-form label-position="top">
        <el-form-item :label="t('Name')"><el-input v-model="f.name" /></el-form-item>
        <el-form-item :label="t('Permissions')">
          <el-checkbox-group v-model="f.permissions" class="perms"><el-checkbox v-for="p in perms" :key="p.code" :value="p.code">{{ t(p.description) }}</el-checkbox></el-checkbox-group>
        </el-form-item>
      </el-form>
      <template #footer><el-button @click="adding = false">{{ t('Cancel') }}</el-button><el-button type="primary" @click="add">{{ t('Create') }}</el-button></template>
    </el-dialog>
  </div>
</template>

<style scoped>
.perms { display: flex; flex-direction: column; }
</style>
