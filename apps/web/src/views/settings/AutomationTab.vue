<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, errorText } from '../../api';
import { session } from '../../session';
import { t } from '../../i18n';
import AttributeConditions from '../../components/AttributeConditions.vue';
import AttributeList, { type AttributeDef } from '../../components/AttributeList.vue';

const INTENTS = ['order_status', 'order_tracking', 'shipping_policy', 'return_policy', 'store_info', 'product_question', 'sizing', 'general', 'greeting', 'refund_request', 'cancellation', 'discount_request', 'compensation', 'complaint', 'delivery_promise', 'spam'];
const rules = ref<any[]>([]);
const agents = ref<any[]>([]);
const teams = ref<Array<{ id: string; name: string }>>([]);
const editing = ref<any>(null);
const f = reactive<any>({});
const convDefs = ref<AttributeDef[]>([]);

async function load() {
  rules.value = await api.get('/automation-rules', { storeId: session.storeId });
}
onMounted(async () => {
  await load();
  agents.value = await api.get('/users/directory');
  teams.value = await api.get('/teams');
  convDefs.value = await api.get('/attributes', { appliesTo: 'conversation' }).catch(() => []);
});

function edit(r?: any) {
  editing.value = r ?? {};
  const c = r?.conditions ?? {};
  const a = r?.actions ?? {};
  Object.assign(f, {
    name: r?.name ?? '',
    isActive: r?.isActive ?? true,
    position: r?.position ?? rules.value.length,
    intents: c.intents ?? [],
    keywords: (c.keywords ?? []).join(', '),
    channelKinds: c.channelKinds ?? [],
    newConversation: c.newConversation ?? null,
    outsideHours: c.outsideHours ?? null,
    orderTotalMin: c.orderTotalMin ?? undefined,
    attributes: c.attributes ?? [],
    setAttributes: { ...(a.setAttributes ?? {}) },
    addTags: (a.addTags ?? []).join(', '),
    assignTo: a.assignTo ?? '',
    assignTeam: a.assignTeam ?? '',
    priority: a.priority ?? '',
    status: a.status ?? '',
    reply: a.reply ?? '',
    disableAi: !!a.disableAi,
    needsHuman: !!a.needsHuman,
    stop: !!a.stop,
  });
}
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
async function save() {
  const conditions: any = {};
  if (f.intents.length) conditions.intents = f.intents;
  if (list(f.keywords).length) conditions.keywords = list(f.keywords);
  if (f.channelKinds.length) conditions.channelKinds = f.channelKinds;
  if (f.newConversation !== null && f.newConversation !== '') conditions.newConversation = f.newConversation;
  if (f.outsideHours !== null && f.outsideHours !== '') conditions.outsideHours = f.outsideHours;
  if (f.orderTotalMin !== undefined && f.orderTotalMin !== null && f.orderTotalMin !== '') conditions.orderTotalMin = Number(f.orderTotalMin);
  const attrs = (f.attributes as any[]).filter((x) => x.op === 'set' || x.op === 'unset' || (x.value !== undefined && x.value !== ''));
  if (attrs.length) conditions.attributes = attrs;
  const actions: any = {};
  if (Object.keys(f.setAttributes).length) actions.setAttributes = f.setAttributes;
  if (list(f.addTags).length) actions.addTags = list(f.addTags);
  if (f.assignTo) actions.assignTo = f.assignTo;
  if (f.assignTeam) actions.assignTeam = f.assignTeam;
  if (f.priority) actions.priority = f.priority;
  if (f.status) actions.status = f.status;
  if (f.reply.trim()) actions.reply = f.reply;
  if (f.disableAi) actions.disableAi = true;
  if (f.needsHuman) actions.needsHuman = true;
  if (f.stop) actions.stop = true;
  const body = { name: f.name, isActive: f.isActive, position: Number(f.position) || 0, conditions, actions };
  try {
    if (editing.value.id) await api.patch(`/automation-rules/${editing.value.id}`, body);
    else await api.post('/automation-rules', { ...body, storeId: session.storeId });
    editing.value = null;
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function remove(r: any) {
  await ElMessageBox.confirm(t('Delete rule "{name}"?', { name: r.name }), { type: 'warning' });
  await api.del(`/automation-rules/${r.id}`);
  await load();
}
async function toggle(r: any) {
  await api.patch(`/automation-rules/${r.id}`, { isActive: !r.isActive });
  await load();
}
function describe(r: any) {
  const c = r.conditions;
  const parts: string[] = [];
  if (c.intents?.length) parts.push(`${t('intent')}: ${c.intents.map((i: string) => t(`intent.${i}`)).join('/')}`);
  if (c.keywords?.length) parts.push(`${t('keywords')}: ${c.keywords.join(', ')}`);
  if (c.channelKinds?.length) parts.push(c.channelKinds.join('/'));
  if (c.newConversation) parts.push(t('new conversation'));
  if (c.outsideHours) parts.push(t('outside hours'));
  if (c.orderTotalMin !== undefined) parts.push(t('latest order ≥ {n}', { n: c.orderTotalMin }));
  for (const a of c.attributes ?? []) parts.push(`${a.key} ${t(`attrOp.${a.op}`)}${a.value !== undefined ? ` ${a.value}` : ''}`);
  return parts.join(' · ') || t('every message');
}
</script>

<template>
  <div>
    <div class="row" style="margin-bottom: 8px">
      <h1 class="grow" style="margin: 0">{{ t('Automation') }}</h1>
      <el-button type="primary" @click="edit()">{{ t('New rule') }}</el-button>
    </div>
    <p class="muted">{{ t('Rules run on every customer message after AI classification, in order. Business hours and auto-replies are under Stores.') }}</p>
    <div v-for="r in rules" :key="r.id" class="card rule">
      <el-switch :model-value="r.isActive" size="small" @change="toggle(r)" />
      <div class="grow" style="cursor: pointer" @click="edit(r)">
        <b>{{ r.name }}</b>
        <div class="small muted">{{ t('When') }}: {{ describe(r) }}</div>
      </div>
      <el-button text size="small" type="danger" @click="remove(r)">{{ t('Delete') }}</el-button>
    </div>
    <el-empty v-if="!rules.length" :description="t('No rules yet.')" />

    <el-dialog :model-value="!!editing" :title="editing?.id ? t('Edit rule') : t('New rule')" width="640px" @close="editing = null">
      <el-form label-position="top">
        <div class="row">
          <el-form-item :label="t('Name')" class="grow"><el-input v-model="f.name" /></el-form-item>
          <el-form-item :label="t('Order')" style="width: 90px"><el-input v-model="f.position" /></el-form-item>
        </div>
        <h4>{{ t('When (all must match)') }}</h4>
        <el-form-item :label="t('Intent is any of')">
          <el-select v-model="f.intents" multiple style="width: 100%"><el-option v-for="i in INTENTS" :key="i" :label="t(`intent.${i}`)" :value="i" /></el-select>
        </el-form-item>
        <el-form-item :label="t('Message contains any of (comma separated)')"><el-input v-model="f.keywords" /></el-form-item>
        <div class="row">
          <el-form-item :label="t('Channel')"><el-checkbox-group v-model="f.channelKinds"><el-checkbox value="email">{{ t('Email') }}</el-checkbox><el-checkbox value="widget">{{ t('Chat') }}</el-checkbox></el-checkbox-group></el-form-item>
          <el-form-item :label="t('New conversation')">
            <el-select v-model="f.newConversation" clearable style="width: 120px"><el-option :label="t('Yes')" :value="true" /><el-option :label="t('No')" :value="false" /></el-select>
          </el-form-item>
          <el-form-item :label="t('Outside business hours')">
            <el-select v-model="f.outsideHours" clearable style="width: 120px"><el-option :label="t('Yes')" :value="true" /><el-option :label="t('No')" :value="false" /></el-select>
          </el-form-item>
        </div>
        <el-form-item :label="t('Latest order total at least (order currency)')">
          <el-input-number v-model="f.orderTotalMin" :min="0" :controls="false" style="width: 160px" />
        </el-form-item>
        <el-form-item :label="t('Custom attributes')"><AttributeConditions v-model="f.attributes" /></el-form-item>
        <h4>{{ t('Then') }}</h4>
        <div class="row">
          <el-form-item :label="t('Add tags')" class="grow"><el-input v-model="f.addTags" /></el-form-item>
          <el-form-item :label="t('Assign to')" class="grow">
            <el-select v-model="f.assignTo" clearable><el-option v-for="a in agents" :key="a.id" :label="a.displayName" :value="a.id" /></el-select>
          </el-form-item>
          <el-form-item v-if="teams.length" :label="t('Hand to team')" class="grow">
            <el-select v-model="f.assignTeam" clearable><el-option v-for="tm in teams" :key="tm.id" :label="tm.name" :value="tm.id" /></el-select>
          </el-form-item>
        </div>
        <div class="row">
          <el-form-item :label="t('Priority')"><el-select v-model="f.priority" clearable style="width: 130px"><el-option v-for="p in ['low', 'normal', 'high', 'urgent']" :key="p" :label="t(`priority.${p}`)" :value="p" /></el-select></el-form-item>
          <el-form-item :label="t('Status')"><el-select v-model="f.status" clearable style="width: 130px"><el-option v-for="s in ['pending', 'resolved', 'snoozed']" :key="s" :label="t(`status.${s}`)" :value="s" /></el-select></el-form-item>
        </div>
        <el-form-item v-if="convDefs.length" :label="t('Set conversation attributes')">
          <AttributeList style="width: 100%; max-width: 360px" :defs="convDefs" :values="f.setAttributes" editable @save="(k: string, v: unknown) => { if (v === null) delete f.setAttributes[k]; else f.setAttributes[k] = v; }" />
        </el-form-item>
        <el-form-item :label="t('Send a fixed reply (not AI)')"><el-input v-model="f.reply" type="textarea" :rows="2" /></el-form-item>
        <el-checkbox v-model="f.disableAi">{{ t('No AI replies') }}</el-checkbox>
        <el-checkbox v-model="f.needsHuman">{{ t('Mark as needs human') }}</el-checkbox>
        <el-checkbox v-model="f.stop">{{ t('Stop processing further rules') }}</el-checkbox>
        <br />
        <el-checkbox v-model="f.isActive">{{ t('Active') }}</el-checkbox>
      </el-form>
      <template #footer>
        <el-button @click="editing = null">{{ t('Cancel') }}</el-button>
        <el-button type="primary" @click="save">{{ t('Save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.rule { display: flex; gap: 12px; align-items: center; margin-bottom: 8px; }
h4 { margin: 10px 0 6px; }
</style>
