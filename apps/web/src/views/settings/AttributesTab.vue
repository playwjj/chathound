<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Plus } from '@element-plus/icons-vue';
import { api, errorText } from '../../api';
import { t } from '../../i18n';

const TYPES = ['text', 'number', 'date', 'list', 'checkbox', 'link'] as const;
const rows = ref<any[]>([]);
const target = ref<'conversation' | 'customer'>('conversation');
const editing = ref<any>(null);
const form = reactive({ label: '', key: '', type: 'text' as (typeof TYPES)[number], options: '', description: '', visitorEditable: false });
const keyTouched = ref(false);

async function load() {
  rows.value = await api.get('/attributes');
}
onMounted(load);
const shown = computed(() => rows.value.filter((r) => r.appliesTo === target.value));

function keyFrom(label: string) {
  const k = label.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
  return /^[a-z]/.test(k) ? k : '';
}
function edit(row?: any) {
  editing.value = row ?? {};
  keyTouched.value = !!row;
  Object.assign(form, { label: row?.label ?? '', key: row?.key ?? '', type: row?.type ?? 'text', options: (row?.options ?? []).join('\n'), description: row?.description ?? '', visitorEditable: !!row?.visitorEditable });
}
function onLabel() {
  if (!keyTouched.value && !editing.value?.id) form.key = keyFrom(form.label);
}
async function save() {
  const options = form.options.split('\n').map((o) => o.trim()).filter(Boolean);
  try {
    if (editing.value.id) {
      await api.patch(`/attributes/${editing.value.id}`, { label: form.label, description: form.description || null, ...(target.value === 'customer' && { visitorEditable: form.visitorEditable }), ...(form.type === 'list' && { options }) });
    } else {
      await api.post('/attributes', { appliesTo: target.value, key: form.key, label: form.label, type: form.type, description: form.description || undefined, ...(target.value === 'customer' && form.visitorEditable && { visitorEditable: true }), ...(form.type === 'list' && { options }) });
    }
    editing.value = null;
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function remove(row: any) {
  try {
    await ElMessageBox.confirm(t('Delete "{title}"? Its values are removed from every {what} too.', { title: row.label, what: row.appliesTo === 'customer' ? t('customer') : t('conversation') }), { type: 'warning' });
  } catch {
    return;
  }
  await api.del(`/attributes/${row.id}`);
  await load();
}
async function move(row: any, delta: number) {
  const list = shown.value;
  const i = list.indexOf(row);
  const j = i + delta;
  if (j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  await Promise.all(list.map((r, pos) => (r.position === pos ? null : api.patch(`/attributes/${r.id}`, { position: pos }))));
  await load();
}
</script>

<template>
  <div style="max-width: 820px">
    <div class="row">
      <h2 class="grow">{{ t('Custom attributes') }}</h2>
      <el-button type="primary" :icon="Plus" @click="edit()">{{ t('New attribute') }}</el-button>
    </div>
    <p class="muted">{{ t('Extra fields agents fill in the conversation sidebar, such as a warranty number or a membership level. The API returns them as customAttributes.') }}</p>
    <el-radio-group v-model="target" style="margin-bottom: 12px">
      <el-radio-button value="conversation">{{ t('Conversation') }}</el-radio-button>
      <el-radio-button value="customer">{{ t('Customer') }}</el-radio-button>
    </el-radio-group>
    <el-table :data="shown" :empty-text="t('No attributes yet')">
      <el-table-column prop="label" :label="t('Name')" min-width="160" />
      <el-table-column :label="t('Key')" min-width="140"><template #default="{ row }"><code>{{ row.key }}</code></template></el-table-column>
      <el-table-column :label="t('Type')" width="110"><template #default="{ row }">{{ t(`attrType.${row.type}`) }}</template></el-table-column>
      <el-table-column :label="t('Choices')" min-width="160"><template #default="{ row }"><span class="muted small">{{ row.options.join(', ') }}</span></template></el-table-column>
      <el-table-column width="200" align="right">
        <template #default="{ row, $index }">
          <el-button text size="small" :disabled="$index === 0" @click="move(row, -1)">↑</el-button>
          <el-button text size="small" :disabled="$index === shown.length - 1" @click="move(row, 1)">↓</el-button>
          <el-button text size="small" @click="edit(row)">{{ t('Edit') }}</el-button>
          <el-button text size="small" type="danger" @click="remove(row)">{{ t('Delete') }}</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog :model-value="!!editing" :title="editing?.id ? t('Edit attribute') : t('New attribute')" width="520px" @close="editing = null">
      <el-form label-position="top">
        <el-form-item :label="t('Name')"><el-input v-model="form.label" maxlength="120" @input="onLabel" /></el-form-item>
        <el-form-item :label="t('Key (used in the API)')">
          <el-input v-model="form.key" :disabled="!!editing?.id" maxlength="64" placeholder="warranty_number" @input="keyTouched = true" />
        </el-form-item>
        <el-form-item :label="t('Type')">
          <el-select v-model="form.type" :disabled="!!editing?.id" style="width: 100%">
            <el-option v-for="ty in TYPES" :key="ty" :value="ty" :label="t(`attrType.${ty}`)" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="form.type === 'list'" :label="t('Choices, one per line')"><el-input v-model="form.options" type="textarea" :rows="4" /></el-form-item>
        <el-form-item :label="t('Help text (optional)')"><el-input v-model="form.description" maxlength="500" /></el-form-item>
        <el-form-item v-if="target === 'customer'">
          <el-checkbox v-model="form.visitorEditable">{{ t('Visitors can fill it in') }}</el-checkbox>
          <div class="small muted">{{ t('Shown in the chat\'s contact form and accepted from the store page. Visitors cannot change other attributes.') }}</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editing = null">{{ t('Cancel') }}</el-button>
        <el-button type="primary" @click="save">{{ t('Save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>
