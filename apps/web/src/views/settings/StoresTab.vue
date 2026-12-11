<script setup lang="ts">
import { reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, errorText } from '../../api';
import { loadStores, session, setStore, type Store } from '../../session';
import { t } from '../../i18n';

const VARS = '{{customer.first_name}}, {{store.name}}';
const DAYS = ['0', '1', '2', '3', '4', '5', '6'];
const store = ref<Store | null>(null);
const agents = ref<Array<{ id: string; displayName: string }>>([]);
void api.get('/users/directory').then((a) => (agents.value = a));
const form = reactive<any>({});

function pick() {
  store.value = session.stores.find((s) => s.id === session.storeId) ?? null;
  if (!store.value) return;
  const s = JSON.parse(JSON.stringify(store.value)) as Store;
  for (const d of DAYS) s.businessHours.days[d] ??= [];
  Object.assign(form, s);
}
watch(() => session.storeId, pick, { immediate: true });

async function create() {
  const { value } = await ElMessageBox.prompt(t('Store name'), t('New store'), { inputPattern: /\S/ });
  try {
    const s = await api.post<Store>('/stores', { name: value, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    await loadStores();
    setStore(s.id);
    pick();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function save() {
  try {
    await api.patch(`/stores/${form.id}`, { name: form.name, timezone: form.timezone, defaultLanguage: form.defaultLanguage, businessHours: form.businessHours, autoReply: form.autoReply });
    await loadStores();
    pick();
    ElMessage.success(t('Saved'));
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
function toggleDay(d: string, on: boolean) {
  form.businessHours.days[d] = on ? [{ start: '09:00', end: '18:00' }] : [];
}
</script>

<template>
  <div>
    <div class="row" style="margin-bottom: 16px">
      <h1 class="grow" style="margin: 0">{{ t('Stores') }}</h1>
      <el-button v-if="!session.me?.storeIds" type="primary" @click="create">{{ t('New store') }}</el-button>
    </div>
    <el-empty v-if="!store" :description="t('No store yet.')" />
    <el-form v-else label-position="top" class="card" style="max-width: 720px">
      <div class="row">
        <el-form-item :label="t('Name')" class="grow"><el-input v-model="form.name" /></el-form-item>
        <el-form-item :label="t('Time zone')" class="grow"><el-input v-model="form.timezone" placeholder="Asia/Shanghai" /></el-form-item>
        <el-form-item :label="t('Default language')" style="width: 120px"><el-input v-model="form.defaultLanguage" /></el-form-item>
      </div>
      <h3>{{ t('Business hours') }}</h3>
      <el-checkbox v-model="form.businessHours.enabled">{{ t('Use business hours (otherwise always open)') }}</el-checkbox>
      <div v-if="form.businessHours.enabled" class="hours">
        <div v-for="d in DAYS" :key="d" class="row day">
          <el-checkbox :model-value="form.businessHours.days[d].length > 0" style="width: 110px" @update:model-value="toggleDay(d, !!$event)">{{ t(`weekday.${d}`) }}</el-checkbox>
          <template v-for="(w, i) in form.businessHours.days[d]" :key="i">
            <el-time-select v-model="w.start" start="00:00" end="23:30" step="00:30" size="small" style="width: 110px" />
            <span>–</span>
            <el-time-select v-model="w.end" start="00:30" end="23:59" step="00:30" size="small" style="width: 110px" />
          </template>
        </div>
      </div>
      <h3>{{ t('Auto-replies') }}</h3>
      <el-checkbox v-model="form.autoReply.acknowledge.enabled">{{ t('Acknowledge new email conversations') }}</el-checkbox>
      <el-input v-if="form.autoReply.acknowledge.enabled" v-model="form.autoReply.acknowledge.text" type="textarea" :rows="2" style="margin: 6px 0 12px" />
      <br />
      <el-checkbox v-model="form.autoReply.outsideHours.enabled">{{ t('Reply outside business hours') }}</el-checkbox>
      <el-input v-if="form.autoReply.outsideHours.enabled" v-model="form.autoReply.outsideHours.text" type="textarea" :rows="2" style="margin-top: 6px" />
      <p class="muted small">{{ t('Variables:') }} <code>{{ VARS }}</code></p>
      <h3>{{ t('Assignment') }}</h3>
      <el-checkbox v-model="form.autoReply.autoAssign.enabled">{{ t('Assign new conversations automatically to online agents (fewest open conversations first)') }}</el-checkbox>
      <h3>{{ t('Reply time target (SLA)') }}</h3>
      <el-checkbox v-model="form.autoReply.sla.enabled">{{ t('Escalate conversations nobody answered in time') }}</el-checkbox>
      <template v-if="form.autoReply.sla.enabled">
        <div class="row" style="margin: 6px 0; flex-wrap: wrap">
          <span>{{ t('Reply within') }}</span>
          <el-input-number v-model="form.autoReply.sla.minutes" :min="1" :max="10080" size="small" />
          <span>{{ t('business minutes; then') }}</span>
          <el-select v-model="form.autoReply.sla.priority" size="small" clearable style="width: 120px" :placeholder="t('Priority')">
            <el-option :label="t('priority.high')" value="high" />
            <el-option :label="t('priority.urgent')" value="urgent" />
          </el-select>
          <el-select v-model="form.autoReply.sla.assignTo" size="small" clearable style="width: 150px" :placeholder="t('Assign to')">
            <el-option v-for="a in agents" :key="a.id" :label="a.displayName" :value="a.id" />
          </el-select>
        </div>
        <p class="muted small">{{ t('Overdue conversations are tagged sla-breached and marked as needing a human. Outside business hours the clock stops.') }}</p>
      </template>
      <h3>{{ t('Satisfaction survey (CSAT)') }}</h3>
      <el-checkbox v-model="form.autoReply.csat.enabled">{{ t('Email a 1-5 rating link after a conversation is resolved') }}</el-checkbox>
      <template v-if="form.autoReply.csat.enabled">
        <div class="row" style="margin: 6px 0">
          <span>{{ t('Send after') }}</span>
          <el-input-number v-model="form.autoReply.csat.delayMinutes" :min="0" :max="1440" size="small" />
          <span>{{ t('minutes (not sent if the conversation is reopened)') }}</span>
        </div>
        <el-input v-model="form.autoReply.csat.text" type="textarea" :rows="2" />
      </template>
      <br />
      <el-button type="primary" @click="save">{{ t('Save') }}</el-button>
    </el-form>
  </div>
</template>

<style scoped>
h3 { margin: 18px 0 8px; font-size: 15px; }
.hours { margin: 8px 0; }
.day { margin: 4px 0; }
</style>
