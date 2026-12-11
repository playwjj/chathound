<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, errorText } from '../../api';
import { session } from '../../session';
import { t } from '../../i18n';
import { timeAgo } from '../../format';

const users = ref<any[]>([]);
const policy = ref<'off' | 'optional' | 'required'>('optional');
const roles = ref<any[]>([]);
const editing = ref<any>(null);
const f = reactive({ username: '', displayName: '', email: '', password: '', roleIds: [] as string[], storeIds: [] as string[], isActive: true });

async function load() {
  [users.value, roles.value] = await Promise.all([api.get('/users'), api.get('/roles')]);
  policy.value = (await api.get('/settings')).twoFactor;
}
onMounted(load);
function edit(u?: any) {
  editing.value = u ?? {};
  Object.assign(f, { username: u?.username ?? '', displayName: u?.displayName ?? '', email: u?.email ?? '', password: '', roleIds: u?.roles.map((r: any) => r.id) ?? [roles.value.find((r) => r.code === 'agent')?.id].filter(Boolean), isActive: u?.isActive ?? true, storeIds: u?.storeIds ?? (session.me?.storeIds ?? []) });
}
async function setPolicy(v: string) {
  try {
    policy.value = (await api.patch('/settings', { twoFactor: v })).twoFactor;
    ElMessage.success(t('Saved'));
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function reset2fa() {
  await ElMessageBox.confirm(t('Remove this agent\'s authenticator? They are signed out and set it up again.'), { type: 'warning' });
  await api.post(`/users/${editing.value.id}/reset-two-factor`);
  ElMessage.success(t('Saved'));
}
async function save() {
  try {
    if (editing.value.id) {
      const body: any = { displayName: f.displayName, email: f.email || undefined };
      if (editing.value.id !== session.me?.id) Object.assign(body, { roleIds: f.roleIds, isActive: f.isActive, storeIds: f.storeIds });
      if (f.password) body.password = f.password;
      await api.patch(`/users/${editing.value.id}`, body);
    } else {
      await api.post('/users', { username: f.username, displayName: f.displayName, email: f.email || undefined, password: f.password, roleIds: f.roleIds, storeIds: f.storeIds });
    }
    editing.value = null;
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
</script>

<template>
  <div>
    <div class="row" style="margin-bottom: 16px">
      <h1 class="grow" style="margin: 0">{{ t('Agents') }}</h1>
      <el-button type="primary" @click="edit()">{{ t('Add agent') }}</el-button>
    </div>
    <div class="card row" style="margin-bottom: 12px">
      <span class="grow">{{ t('Two-factor sign-in') }}</span>
      <el-radio-group :model-value="policy" size="small" @update:model-value="setPolicy($event as string)">
        <el-radio-button value="off">{{ t('Off') }}</el-radio-button>
        <el-radio-button value="optional">{{ t('Optional') }}</el-radio-button>
        <el-radio-button value="required">{{ t('Required for everyone') }}</el-radio-button>
      </el-radio-group>
    </div>
    <el-table :data="users" class="card" style="padding: 0" @row-click="edit">
      <el-table-column prop="displayName" :label="t('Name')" min-width="140" />
      <el-table-column prop="username" :label="t('Username')" width="140" />
      <el-table-column :label="t('Roles')" min-width="160"><template #default="{ row }">{{ row.roles.map((r: any) => t(r.name)).join(', ') }}</template></el-table-column>
      <el-table-column :label="t('Stores')" min-width="140">
        <template #default="{ row }">{{ row.storeIds.length ? row.storeIds.map((id: string) => session.stores.find((s) => s.id === id)?.name ?? '—').join(', ') : t('All stores') }}</template>
      </el-table-column>
      <el-table-column :label="t('Status')" width="100"><template #default="{ row }"><el-tag size="small" :type="row.isActive ? 'success' : 'info'">{{ row.isActive ? t('Active') : t('Disabled') }}</el-tag></template></el-table-column>
      <el-table-column :label="t('Last sign-in')" width="120"><template #default="{ row }">{{ timeAgo(row.lastLoginAt) }}</template></el-table-column>
    </el-table>
    <el-dialog :model-value="!!editing" :title="editing?.id ? t('Edit agent') : t('Add agent')" width="520px" @close="editing = null">
      <el-form label-position="top">
        <el-form-item v-if="!editing?.id" :label="t('Username')"><el-input v-model="f.username" /></el-form-item>
        <el-form-item :label="t('Display name')"><el-input v-model="f.displayName" /></el-form-item>
        <el-form-item :label="t('Email address')"><el-input v-model="f.email" /></el-form-item>
        <el-form-item :label="editing?.id ? t('New temporary password (optional)') : t('Temporary password')"><el-input v-model="f.password" type="password" show-password /></el-form-item>
        <template v-if="editing?.id !== session.me?.id">
          <el-form-item :label="t('Roles')">
            <el-checkbox-group v-model="f.roleIds"><el-checkbox v-for="r in roles" :key="r.id" :value="r.id">{{ t(r.name) }}</el-checkbox></el-checkbox-group>
          </el-form-item>
          <el-form-item :label="t('Stores this agent works on')">
            <el-select v-model="f.storeIds" multiple :placeholder="t('All stores')" style="width: 100%">
              <el-option v-for="st in session.stores" :key="st.id" :label="st.name" :value="st.id" />
            </el-select>
            <div class="muted small">{{ t('Leave empty for all stores. Agents limited to some stores see nothing of the others: conversations, customers, knowledge, reports.') }}</div>
          </el-form-item>
          <el-checkbox v-if="editing?.id" v-model="f.isActive">{{ t('Active') }}</el-checkbox>
        </template>
        <p class="muted small">{{ t('The agent chooses their own password at first sign-in.') }}</p>
        <el-button v-if="editing?.id && editing.id !== session.me?.id" size="small" @click="reset2fa">{{ t('Reset two-factor (lost phone)') }}</el-button>
      </el-form>
      <template #footer>
        <el-button @click="editing = null">{{ t('Cancel') }}</el-button>
        <el-button type="primary" @click="save">{{ t('Save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>
