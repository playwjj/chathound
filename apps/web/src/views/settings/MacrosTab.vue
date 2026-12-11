<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, errorText } from '../../api';
import { can, session } from '../../session';
import { t } from '../../i18n';

const VARS = ['customer.first_name', 'customer.name', 'order.number', 'order.status', 'order.tracking_number', 'order.tracking_url', 'agent.name', 'store.name'].map((v) => `{{${v}}}`).join(', ');
const macros = ref<any[]>([]);
const editing = ref<any>(null);
const f = reactive({ name: '', body: '', tags: '', shared: false });

async function load() {
  macros.value = await api.get('/macros', { storeId: session.storeId });
}
onMounted(load);
function edit(m?: any) {
  editing.value = m ?? {};
  Object.assign(f, { name: m?.name ?? '', body: m?.body ?? '', tags: (m?.tags ?? []).join(', '), shared: m ? m.storeId === null : false });
}
async function save() {
  const tags = f.tags.split(',').map((x) => x.trim()).filter(Boolean);
  try {
    if (editing.value.id) await api.patch(`/macros/${editing.value.id}`, { name: f.name, body: f.body, tags });
    else await api.post('/macros', { name: f.name, body: f.body, tags, storeId: f.shared ? null : session.storeId });
    editing.value = null;
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function remove(m: any) {
  await ElMessageBox.confirm(t('Delete "{title}"?', { title: m.name }), { type: 'warning' });
  await api.del(`/macros/${m.id}`);
  await load();
}
</script>

<template>
  <div>
    <div class="row" style="margin-bottom: 8px">
      <h1 class="grow" style="margin: 0">{{ t('Canned responses') }}</h1>
      <el-button v-if="can('macros.manage')" type="primary" @click="edit()">{{ t('New canned response') }}</el-button>
    </div>
    <p class="muted">{{ t('Type / in the reply box to insert one. Variables:') }} <code>{{ VARS }}</code></p>
    <el-table :data="macros" class="card" style="padding: 0">
      <el-table-column prop="name" :label="t('Name')" width="200" />
      <el-table-column :label="t('Text')"><template #default="{ row }"><span class="ellipsis" style="display: block">{{ row.body }}</span></template></el-table-column>
      <el-table-column :label="t('Scope')" width="110"><template #default="{ row }">{{ row.storeId ? t('This store') : t('All stores') }}</template></el-table-column>
      <el-table-column v-if="can('macros.manage')" width="150">
        <template #default="{ row }">
          <el-button text size="small" @click="edit(row)">{{ t('Edit') }}</el-button>
          <el-button text size="small" type="danger" @click="remove(row)">{{ t('Delete') }}</el-button>
        </template>
      </el-table-column>
    </el-table>
    <el-dialog :model-value="!!editing" :title="t('Canned response')" width="600px" @close="editing = null">
      <el-form label-position="top">
        <el-form-item :label="t('Name (shortcut)')"><el-input v-model="f.name" placeholder="tracking" /></el-form-item>
        <el-form-item :label="t('Text')"><el-input v-model="f.body" type="textarea" :rows="6" /></el-form-item>
        <el-form-item :label="t('Tags added when used')"><el-input v-model="f.tags" /></el-form-item>
        <el-checkbox v-if="!editing?.id" v-model="f.shared">{{ t('Available in all stores') }}</el-checkbox>
      </el-form>
      <template #footer>
        <el-button @click="editing = null">{{ t('Cancel') }}</el-button>
        <el-button type="primary" @click="save">{{ t('Save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>
