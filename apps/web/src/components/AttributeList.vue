<script setup lang="ts">
import { ref } from 'vue';
import { t } from '../i18n';

export interface AttributeDef {
  id: string;
  key: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'list' | 'checkbox' | 'link';
  options: string[];
  description: string | null;
}

const props = defineProps<{ defs: AttributeDef[]; values: Record<string, unknown>; editable: boolean }>();
const emit = defineEmits<{ save: [key: string, value: unknown] }>();

const editing = ref<string | null>(null);
const draft = ref<any>(null);

function start(d: AttributeDef) {
  if (!props.editable || d.type === 'checkbox') return;
  editing.value = d.key;
  draft.value = props.values[d.key] ?? (d.type === 'number' ? undefined : '');
}
function commit(d: AttributeDef) {
  if (editing.value !== d.key) return;
  editing.value = null;
  const v = draft.value === '' || draft.value === undefined ? null : draft.value;
  if (v !== (props.values[d.key] ?? null)) emit('save', d.key, v);
}
function show(d: AttributeDef) {
  const v = props.values[d.key];
  if (v === undefined || v === null || v === '') return '—';
  if (d.type === 'checkbox') return v ? t('Yes') : t('No');
  return String(v);
}
</script>

<template>
  <div>
    <div v-for="d in defs" :key="d.key" class="kv" :title="d.description ?? ''">
      <span>{{ d.label }}</span>
      <el-checkbox v-if="d.type === 'checkbox'" :model-value="!!values[d.key]" :disabled="!editable" size="small" @update:model-value="emit('save', d.key, $event ? true : null)" />
      <el-select v-else-if="d.type === 'list' && editable" :model-value="(values[d.key] as string) ?? ''" size="small" clearable placeholder="—" class="pick" @update:model-value="emit('save', d.key, $event || null)">
        <el-option v-for="o in d.options" :key="o" :label="o" :value="o" />
      </el-select>
      <el-date-picker v-else-if="d.type === 'date' && editable" :model-value="(values[d.key] as string) ?? ''" type="date" value-format="YYYY-MM-DD" size="small" placeholder="—" class="pick" @update:model-value="emit('save', d.key, $event || null)" />
      <template v-else-if="editing === d.key">
        <el-input-number v-if="d.type === 'number'" v-model="draft" size="small" controls-position="right" style="width: 150px" @blur="commit(d)" @keydown.enter="commit(d)" />
        <el-input v-else v-model="draft" size="small" style="width: 150px" autofocus @blur="commit(d)" @keydown.enter="commit(d)" @keydown.esc="editing = null" />
      </template>
      <span v-else-if="d.type === 'link' && values[d.key]" class="val row" style="gap: 4px">
        <a :href="String(values[d.key])" target="_blank" rel="noopener noreferrer" class="ellipsis">{{ values[d.key] }}</a>
        <span v-if="editable" class="edit" :title="t('Edit')" @click="start(d)">✎</span>
      </span>
      <span v-else class="val ellipsis" :class="{ edit: editable }" @click="start(d)">{{ show(d) }}</span>
    </div>
  </div>
</template>

<style scoped>
.kv { display: flex; justify-content: space-between; align-items: center; padding: 4px 0; font-size: 13px; gap: 8px; min-height: 28px; }
.kv > span:first-child { color: var(--ch-muted); }
.val { max-width: 160px; text-align: right; }
.pick { width: 150px; }
.edit { cursor: pointer; border-bottom: 1px dashed var(--ch-border); }
</style>
