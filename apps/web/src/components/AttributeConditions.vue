<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Plus, Close } from '@element-plus/icons-vue';
import { api } from '../api';
import { t } from '../i18n';

export interface AttrCondition {
  target: 'conversation' | 'customer';
  key: string;
  op: 'eq' | 'ne' | 'set' | 'unset' | 'gt' | 'lt';
  value?: string | number | boolean;
}
interface Def { key: string; label: string; type: string; options: string[]; appliesTo: 'conversation' | 'customer' }

/** Editable list of custom attribute conditions (inbox filter, automation rules). */
const model = defineModel<AttrCondition[]>({ default: () => [] });
defineProps<{ size?: 'small' | 'default' }>();
const defs = ref<Def[]>([]);
onMounted(async () => {
  defs.value = await api.get<Def[]>('/attributes').catch(() => []);
});

const id = (d: { appliesTo?: string; target?: string; key: string }) => `${d.appliesTo ?? d.target}.${d.key}`;
const defOf = (c: AttrCondition) => defs.value.find((d) => d.appliesTo === c.target && d.key === c.key);
const OPS = computed(() => (c: AttrCondition) => {
  const type = defOf(c)?.type;
  const base: AttrCondition['op'][] = type === 'checkbox' ? ['eq', 'set', 'unset'] : ['eq', 'ne', 'set', 'unset'];
  return type === 'number' || type === 'date' ? [...base, 'gt', 'lt'] : base;
});
const needsValue = (c: AttrCondition) => c.op !== 'set' && c.op !== 'unset';

function add() {
  const d = defs.value[0];
  if (!d) return;
  model.value = [...model.value, { target: d.appliesTo, key: d.key, op: d.type === 'checkbox' ? 'eq' : 'eq', ...(d.type === 'checkbox' && { value: true }) }];
}
function update(i: number, patch: Partial<AttrCondition>) {
  const next = model.value.map((c, j) => (j === i ? { ...c, ...patch } : c));
  if (!needsValue(next[i]!)) delete next[i]!.value;
  model.value = next;
}
function pickAttr(i: number, ref: string) {
  const d = defs.value.find((x) => id(x) === ref);
  if (d) update(i, { target: d.appliesTo, key: d.key, op: 'eq', value: d.type === 'checkbox' ? true : undefined });
}
function remove(i: number) {
  model.value = model.value.filter((_, j) => j !== i);
}
</script>

<template>
  <div class="conds">
    <div v-for="(c, i) in model" :key="i" class="cond">
      <el-select :model-value="id(c)" :teleported="false" :size="size" filterable class="attr" @update:model-value="pickAttr(i, $event as string)">
        <el-option-group :label="t('Conversation')">
          <el-option v-for="d in defs.filter((x) => x.appliesTo === 'conversation')" :key="id(d)" :value="id(d)" :label="d.label" />
        </el-option-group>
        <el-option-group :label="t('Customer')">
          <el-option v-for="d in defs.filter((x) => x.appliesTo === 'customer')" :key="id(d)" :value="id(d)" :label="d.label" />
        </el-option-group>
      </el-select>
      <el-select :model-value="c.op" :teleported="false" :size="size" class="op" @update:model-value="update(i, { op: $event as AttrCondition['op'] })">
        <el-option v-for="op in OPS(c)" :key="op" :value="op" :label="t(`attrOp.${op}`)" />
      </el-select>
      <template v-if="needsValue(c)">
        <el-select v-if="defOf(c)?.type === 'list'" :model-value="c.value as string" :teleported="false" :size="size" class="val" @update:model-value="update(i, { value: $event as string })">
          <el-option v-for="o in defOf(c)!.options" :key="o" :value="o" :label="o" />
        </el-select>
        <el-select v-else-if="defOf(c)?.type === 'checkbox'" :model-value="c.value === true || c.value === 'true'" :teleported="false" :size="size" class="val" @update:model-value="update(i, { value: $event as boolean })">
          <el-option :value="true" :label="t('Yes')" />
          <el-option :value="false" :label="t('No')" />
        </el-select>
        <el-date-picker v-else-if="defOf(c)?.type === 'date'" :model-value="c.value as string" type="date" value-format="YYYY-MM-DD" :teleported="false" :size="size" class="val" @update:model-value="update(i, { value: $event as string })" />
        <el-input-number v-else-if="defOf(c)?.type === 'number'" :model-value="c.value as number" :size="size" controls-position="right" class="val" @update:model-value="update(i, { value: $event ?? undefined })" />
        <el-input v-else :model-value="(c.value as string) ?? ''" :size="size" class="val" @update:model-value="update(i, { value: $event })" />
      </template>
      <el-button :icon="Close" :size="size" text :aria-label="t('Remove')" @click="remove(i)" />
    </div>
    <el-button v-if="defs.length" :icon="Plus" :size="size" text @click="add">{{ t('Attribute condition') }}</el-button>
    <span v-else class="muted small">{{ t('No custom attributes defined yet (Settings → Custom attributes).') }}</span>
  </div>
</template>

<style scoped>
.conds { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.cond { display: flex; gap: 4px; align-items: center; width: 100%; flex-wrap: wrap; }
.attr { width: 130px; }
.op { width: 92px; }
.val { width: 120px; }
</style>
