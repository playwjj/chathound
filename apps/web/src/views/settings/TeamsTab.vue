<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, errorText } from '../../api';
import { t } from '../../i18n';

type Team = { id: string; name: string; description: string; autoAssign: boolean; openConversations: number; members: Array<{ id: string; name: string; availability: string }> };
const teams = ref<Team[]>([]);
const agents = ref<Array<{ id: string; displayName: string }>>([]);
const editing = ref<Team | null | 'new'>(null);
const f = reactive({ name: '', description: '', autoAssign: true, memberIds: [] as string[] });

async function load() {
  [teams.value, agents.value] = await Promise.all([api.get<Team[]>('/teams'), api.get('/users/directory')]);
}
onMounted(load);

function open(tm: Team | 'new') {
  editing.value = tm;
  Object.assign(f, tm === 'new' ? { name: '', description: '', autoAssign: true, memberIds: [] } : { name: tm.name, description: tm.description, autoAssign: tm.autoAssign, memberIds: tm.members.map((m) => m.id) });
}
async function save() {
  try {
    if (editing.value === 'new') await api.post('/teams', f);
    else if (editing.value) await api.patch(`/teams/${editing.value.id}`, f);
    editing.value = null;
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function remove(tm: Team) {
  await ElMessageBox.confirm(t('Delete "{title}"? Its conversations stay, without a team.', { title: tm.name }), { type: 'warning' });
  await api.del(`/teams/${tm.id}`);
  await load();
}
</script>

<template>
  <div>
    <div class="row" style="margin-bottom: 8px">
      <h1 class="grow" style="margin: 0">{{ t('Teams') }}</h1>
      <el-button type="primary" @click="open('new')">{{ t('New team') }}</el-button>
    </div>
    <p class="muted">{{ t('Group agents (returns desk, wholesale, a language). Conversations can be handed to a team; rules can route to it; with auto-assign on, its online members take turns.') }}</p>
    <el-table :data="teams" class="card" style="padding: 0" :empty-text="t('No teams yet')">
      <el-table-column :label="t('Name')" min-width="160">
        <template #default="{ row }"><b>{{ row.name }}</b><div class="muted small">{{ row.description }}</div></template>
      </el-table-column>
      <el-table-column :label="t('Members')" min-width="220">
        <template #default="{ row }">
          <span v-for="m in row.members" :key="m.id" class="member"><span class="dot" :class="{ on: m.availability === 'online' }" />{{ m.name }}</span>
          <span v-if="!row.members.length" class="muted">—</span>
        </template>
      </el-table-column>
      <el-table-column :label="t('Auto-assign')" width="110"><template #default="{ row }">{{ row.autoAssign ? t('On') : t('Off') }}</template></el-table-column>
      <el-table-column :label="t('Open')" width="80" prop="openConversations" />
      <el-table-column width="140">
        <template #default="{ row }">
          <el-button text size="small" @click="open(row)">{{ t('Edit') }}</el-button>
          <el-button text size="small" type="danger" @click="remove(row)">{{ t('Delete') }}</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog :model-value="!!editing" :title="editing === 'new' ? t('New team') : t('Edit team')" width="480px" @close="editing = null">
      <el-form label-position="top" @submit.prevent="save">
        <el-form-item :label="t('Name')"><el-input v-model="f.name" maxlength="80" /></el-form-item>
        <el-form-item :label="t('Description')"><el-input v-model="f.description" maxlength="300" /></el-form-item>
        <el-form-item :label="t('Members')">
          <el-select v-model="f.memberIds" multiple filterable style="width: 100%">
            <el-option v-for="a in agents" :key="a.id" :label="a.displayName" :value="a.id" />
          </el-select>
        </el-form-item>
        <el-checkbox v-model="f.autoAssign">{{ t('Auto-assign conversations handed to this team to its online members') }}</el-checkbox>
      </el-form>
      <template #footer>
        <el-button @click="editing = null">{{ t('Cancel') }}</el-button>
        <el-button type="primary" :disabled="!f.name.trim()" @click="save">{{ t('Save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.member { display: inline-flex; align-items: center; gap: 4px; margin-right: 10px; }
.dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ch-muted); }
.dot.on { background: #22c55e; }
</style>
