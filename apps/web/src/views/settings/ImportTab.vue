<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { api, errorText } from '../../api';
import { session } from '../../session';
import { t } from '../../i18n';
import { dateTime } from '../../format';

const channels = ref<any[]>([]);
const runs = ref<any[]>([]);
const f = reactive({ channelId: '', format: 'mbox', ourAddresses: '', tag: 'imported', attachments: true });
const file = ref<File | null>(null);
const busy = ref(false);
let timer: ReturnType<typeof setInterval> | undefined;

async function load() {
  runs.value = await api.get('/imports', { storeId: session.storeId });
}
onMounted(async () => {
  channels.value = (await api.get('/channels', { storeId: session.storeId })).filter((c: any) => c.kind === 'email');
  f.channelId = channels.value[0]?.id ?? '';
  await load();
  timer = setInterval(() => {
    if (runs.value.some((r) => r.status === 'queued' || r.status === 'running')) void load();
  }, 3000);
});
onBeforeUnmount(() => clearInterval(timer));

function pick(e: Event) {
  file.value = (e.target as HTMLInputElement).files?.[0] ?? null;
  const name = file.value?.name.toLowerCase() ?? '';
  if (name.endsWith('.csv')) f.format = 'csv';
  else if (name.endsWith('.json') || name.endsWith('.ndjson')) f.format = 'json';
  else if (name.endsWith('.mbox') || name.endsWith('.mbx')) f.format = 'mbox';
}

async function start() {
  if (!file.value) return;
  busy.value = true;
  const form = new FormData();
  form.append('channelId', f.channelId);
  form.append('format', f.format);
  if (f.format === 'mbox' && f.ourAddresses) form.append('ourAddresses', f.ourAddresses);
  form.append('tag', f.tag);
  form.append('attachments', String(f.attachments));
  form.append('file', file.value);
  try {
    await api.post('/imports', form);
    ElMessage.success(t('Import started'));
    file.value = null;
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    busy.value = false;
  }
}
const statusType = (s: string) => (s === 'done' ? 'success' : s === 'failed' ? 'danger' : 'info');
</script>

<template>
  <div style="max-width: 860px">
    <h1>{{ t('Import history') }}</h1>
    <p class="muted">{{ t('Bring past conversations over so agents and customers see the full history. Imported conversations keep their dates, are marked resolved, and trigger nothing: no AI, automation, emails or webhooks. Importing the same file again skips what is already there.') }}</p>
    <el-empty v-if="!channels.length" :description="t('Add an email channel first: imported conversations belong to it.')" />
    <el-form v-else label-position="top" class="card">
      <div class="row">
        <el-form-item :label="t('Channel')" class="grow">
          <el-select v-model="f.channelId"><el-option v-for="c in channels" :key="c.id" :label="`${c.name} (${c.settings.address || '—'})`" :value="c.id" /></el-select>
        </el-form-item>
        <el-form-item :label="t('Format')" class="grow">
          <el-select v-model="f.format">
            <el-option value="mbox" :label="t('MBOX (Gmail Takeout, Thunderbird, Apple Mail)')" />
            <el-option value="csv" :label="t('CSV (one row per message)')" />
            <el-option value="json" :label="t('JSON / NDJSON (one object per conversation)')" />
          </el-select>
        </el-form-item>
      </div>
      <el-form-item v-if="f.format === 'mbox'" :label="t('Your addresses (mail from these counts as your replies)')">
        <el-input v-model="f.ourAddresses" placeholder="support@yourstore.com, alice@yourstore.com" />
      </el-form-item>
      <p v-if="f.format === 'csv'" class="muted small">{{ t('Columns') }}: <code>conversation_id, message_id, created_at, direction (in/out), customer_email, customer_name, author, subject, body, status, tags</code></p>
      <p v-if="f.format === 'json'" class="muted small">
        <code>{"conversations": [{"id", "subject", "status", "tags", "customer": {"email", "name"}, "messages": [{"id", "createdAt", "direction", "author", "body"}]}]}</code>
      </p>
      <div class="row">
        <el-form-item :label="t('Tag')"><el-input v-model="f.tag" style="width: 160px" /></el-form-item>
        <el-form-item v-if="f.format === 'mbox'" :label="t('Attachments')"><el-switch v-model="f.attachments" /></el-form-item>
      </div>
      <div class="row">
        <input type="file" accept=".mbox,.mbx,.csv,.json,.ndjson,text/plain" @change="pick" />
        <span class="grow" />
        <el-button type="primary" :loading="busy" :disabled="!file || !f.channelId" @click="start">{{ t('Import') }}</el-button>
      </div>
    </el-form>
    <h3>{{ t('Imports') }}</h3>
    <el-table :data="runs" class="card" style="padding: 0">
      <el-table-column :label="t('Time')" width="170"><template #default="{ row }">{{ dateTime(row.createdAt) }}</template></el-table-column>
      <el-table-column prop="filename" :label="t('File')" min-width="160" />
      <el-table-column prop="format" :label="t('Format')" width="80" />
      <el-table-column :label="t('Status')" width="100"><template #default="{ row }"><el-tag size="small" :type="statusType(row.status)">{{ t(`import.${row.status}`) }}</el-tag></template></el-table-column>
      <el-table-column :label="t('Result')" min-width="240">
        <template #default="{ row }">
          <span v-if="row.stats">{{ t('{imported} messages in {conversations} new conversations, {skipped} already there', row.stats) }}</span>
          <div v-if="row.error" class="err small">{{ row.error }}</div>
          <div v-for="(e, i) in row.stats?.errors ?? []" :key="i" class="err small">{{ e }}</div>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>

<style scoped>
.err { color: #e5484d; }
h3 { margin: 20px 0 8px; }
</style>
