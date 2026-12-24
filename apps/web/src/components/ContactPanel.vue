<script setup lang="ts">
import CopilotCard from './CopilotCard.vue';
import { onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Refresh, CircleCheck, Warning, Link } from '@element-plus/icons-vue';
import { api, errorText } from '../api';
import { can, session } from '../session';
import { t } from '../i18n';
import { dateTime, money, timeAgo, usd } from '../format';
import AttributeList, { type AttributeDef } from './AttributeList.vue';

const props = defineProps<{ conversation: any }>();
const emit = defineEmits<{ changed: []; insertMacro: [id: string]; insertText: [text: string] }>();
const router = useRouter();

const customer = ref<any>(null);
const cost = ref<{ runs: number; cost: number; promptTokens: number; completionTokens: number } | null>(null);
const refreshing = ref(false);
const csat = ref<Array<{ status: string; rating: number | null; comment: string | null }>>([]);
const tagInput = ref('');
const note = ref('');
const open = ref(['conv', 'attrs', 'quotations', 'orders', 'contact']);
const defs = ref<Array<AttributeDef & { appliesTo: 'customer' | 'conversation' }>>([]);
const convDefs = () => defs.value.filter((d) => d.appliesTo === 'conversation');
const customerDefs = () => defs.value.filter((d) => d.appliesTo === 'customer');
let defsLoaded = false;
async function saveAttribute(target: 'conversation' | 'customer', key: string, value: unknown) {
  try {
    if (target === 'conversation') {
      const r = await api.put(`/conversations/${props.conversation.id}/attributes`, { values: { [key]: value } });
      props.conversation.customAttributes = r.customAttributes;
      emit('changed');
    } else {
      const r = await api.put(`/customers/${customer.value.id}/attributes`, { values: { [key]: value } });
      customer.value.customAttributes = r.customAttributes;
    }
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
// --- participants (followers of this conversation)
const participants = ref<Array<{ id: string; name: string }>>([]);
const directory = ref<Array<{ id: string; displayName: string }>>([]);
const following = () => participants.value.some((p) => p.id === session.me?.id);
async function loadParticipants() {
  participants.value = await api.get(`/conversations/${props.conversation.id}/participants`).catch(() => []);
}
async function toggleFollow() {
  try {
    participants.value = following()
      ? await api.del(`/conversations/${props.conversation.id}/participants/me`)
      : await api.post(`/conversations/${props.conversation.id}/participants`, { userId: 'me' });
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function addParticipant(userId: string) {
  if (!userId) return;
  try {
    participants.value = await api.post(`/conversations/${props.conversation.id}/participants`, { userId });
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function removeParticipant(userId: string) {
  try {
    participants.value = await api.del(`/conversations/${props.conversation.id}/participants/${userId}`);
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
const merging = ref(false);
const mergeQ = ref('');
const mergeHits = ref<any[]>([]);
async function exportData() {
  const r = await fetch(`/v1/customers/${customer.value.id}/export`, { credentials: 'same-origin' });
  if (!r.ok) return ElMessage.error(t('Export failed'));
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = `customer-${customer.value.email ?? customer.value.id}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
async function erase() {
  const expected = customer.value.email ?? 'DELETE';
  let value = '';
  try {
    ({ value } = await ElMessageBox.prompt(
      t('This permanently deletes the customer, all their conversations, messages, attachments, order snapshots, AI records and ratings in ChatHound. The store itself is not changed. Type {what} to confirm.', { what: expected }),
      t('Erase customer data'),
      { type: 'warning', confirmButtonText: t('Erase'), confirmButtonClass: 'el-button--danger', inputPlaceholder: expected },
    ));
  } catch {
    return;
  }
  try {
    const r = await api.post(`/customers/${customer.value.id}/erase`, { confirm: value });
    ElMessage.success(t('Erased: {conversations} conversations, {messages} messages, {orders} orders', r));
    router.push('/inbox');
    emit('changed');
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function searchMerge() {
  const r = await api.get('/customers', { storeId: props.conversation.storeId, q: mergeQ.value || undefined, pageSize: 10 });
  mergeHits.value = r.data.filter((x: any) => x.id !== customer.value.id);
}
async function mergeInto(target: any) {
  try {
    await ElMessageBox.confirm(
      t('Merge {source} into {target}? Conversations, orders and contact details move to {target}; this cannot be undone.', {
        source: customer.value.name || customer.value.email || t('Visitor'),
        target: target.name || target.email,
      }),
      { type: 'warning' },
    );
  } catch {
    return;
  }
  try {
    await api.post(`/customers/${target.id}/merge`, { sourceId: customer.value.id });
    merging.value = false;
    emit('changed');
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}

async function load() {
  if (!defsLoaded) {
    defs.value = await api.get('/attributes').catch(() => []);
    defsLoaded = true;
  }
  customer.value = await api.get(`/customers/${props.conversation.customer.id}`);
  note.value = customer.value.note ?? '';
  cost.value = await api.get(`/conversations/${props.conversation.id}/ai-cost`).catch(() => null);
  csat.value = await api.get(`/conversations/${props.conversation.id}/csat`).catch(() => []);
  void loadShipments();
  void loadQuotations();
  void loadParticipants();
  if (!directory.value.length) directory.value = await api.get('/users/directory').catch(() => []);
}
/** Read live from QuoteHound; the section is there only when the store is connected to it. */
interface Quotation { number: string; kind: string; status: string; currency: string | null; total: string | null; validUntil: string | null; createdAt: string | null; adminUrl: string | null }
const quotes = ref<{ connected: boolean; quotations: Quotation[]; error: string | null } | null>(null);
const loadingQuotes = ref(false);
async function loadQuotations() {
  const id = customer.value.id;
  if (quotesOf !== id) quotes.value = null;
  quotesOf = id;
  loadingQuotes.value = true;
  const r = await api.get(`/customers/${id}/quotations`).catch(() => null);
  // Another conversation was opened meanwhile.
  if (quotesOf !== id) return;
  quotes.value = r;
  loadingQuotes.value = false;
}
let quotesOf = '';
const quoteTag = (status: string) => (status === 'pending' || status === 'production' ? 'warning' : status === 'quoted' || status === 'shipped' ? 'primary' : status === 'accepted' || status === 'completed' ? 'success' : 'info');
/** Live parcel status per tracking number (when a tracking service is set up). */
const shipments = ref<Record<string, any>>({});
async function loadShipments() {
  shipments.value = {};
  const hasTracking = (customer.value?.orders ?? []).some((o: any) => o.tracking?.some((t: any) => t.number));
  if (!hasTracking) return;
  shipments.value = await api.get(`/customers/${customer.value.id}/shipments`).catch(() => ({}));
}
const shipTag = (state: string) => (state === 'delivered' ? 'success' : state === 'exception' || state === 'failed_attempt' || state === 'expired' ? 'danger' : state === 'out_for_delivery' || state === 'available_for_pickup' ? 'warning' : 'info');
onMounted(load);
watch(() => props.conversation.id, load);

async function refreshOrders() {
  refreshing.value = true;
  try {
    customer.value.orders = await api.post(`/customers/${customer.value.id}/refresh-orders`);
    void loadShipments();
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    refreshing.value = false;
  }
}
async function addTag() {
  const tag = tagInput.value.trim();
  tagInput.value = '';
  if (!tag) return;
  await setTags([...props.conversation.tags, tag]);
}
async function setTags(tags: string[]) {
  try {
    await api.patch(`/conversations/${props.conversation.id}`, { tags });
    emit('changed');
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function setPriority(priority: string) {
  await api.patch(`/conversations/${props.conversation.id}`, { priority });
  emit('changed');
}
async function saveNote() {
  if (note.value === (customer.value.note ?? '')) return;
  try {
    await api.patch(`/customers/${customer.value.id}`, { note: note.value });
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
const fulfillmentType = (s: string | null) => (s === 'fulfilled' ? 'success' : s === 'partially_fulfilled' ? 'warning' : 'info');
</script>

<template>
  <aside class="panel">
    <template v-if="customer">
      <div class="who">
        <div class="name">{{ customer.name || t('Visitor') }}</div>
        <div class="muted small">{{ customer.email || t('No verified email') }}</div>
        <div class="row small" style="margin-top: 4px">
          <span v-if="customer.verified" class="ok"><el-icon><CircleCheck /></el-icon> {{ t('Verified') }}</span>
          <span v-else class="warn" :title="t('Anonymous visitors never get order details from the AI.')"><el-icon><Warning /></el-icon> {{ t('Not verified') }}</span>
        </div>
        <div v-for="i in customer.identities.filter((x: any) => x.kind === 'email_claim')" :key="i.value" class="muted small">{{ t('Left email (unverified)') }}: {{ i.value }}</div>
      </div>

      <CopilotCard :conversation-id="conversation.id" :last-message-at="conversation.lastMessageAt" @insert-macro="emit('insertMacro', $event)" @insert-text="emit('insertText', $event)" />
      <el-collapse v-model="open">
        <el-collapse-item :title="t('Conversation')" name="conv">
          <div class="kv"><span>{{ t('Priority') }}</span>
            <el-select :model-value="conversation.priority" size="small" style="width: 110px" :disabled="!can('inbox.manage')" @update:model-value="setPriority($event as string)">
              <el-option v-for="p in ['low', 'normal', 'high', 'urgent']" :key="p" :label="t(`priority.${p}`)" :value="p" />
            </el-select>
          </div>
          <div class="kv parts"><span>{{ t('Participants') }}</span>
            <span class="plist">
              <el-tag v-for="p in participants" :key="p.id" size="small" :closable="p.id === session.me?.id || can('inbox.manage')" @close="removeParticipant(p.id)">{{ p.name }}</el-tag>
              <el-button size="small" text @click="toggleFollow">{{ following() ? t('Unfollow') : t('Follow') }}</el-button>
              <el-select v-if="can('inbox.reply')" model-value="" size="small" filterable :placeholder="t('Add')" style="width: 90px" @update:model-value="addParticipant($event as string)">
                <el-option v-for="a in directory.filter((d) => !participants.some((p) => p.id === d.id))" :key="a.id" :label="a.displayName" :value="a.id" />
              </el-select>
            </span>
          </div>
          <div class="kv"><span>{{ t('Intent') }}</span><span>{{ conversation.intent ? t(`intent.${conversation.intent}`) : '—' }}</span></div>
          <div class="kv"><span>{{ t('AI tier') }}</span><span><span v-if="conversation.aiTier" class="pill" :class="conversation.aiTier.toLowerCase()">{{ conversation.aiTier }}</span><span v-else>—</span>
            <span v-if="conversation.intentConfidence !== null" class="muted small"> {{ Math.round(conversation.intentConfidence * 100) }}%</span></span>
          </div>
          <div class="kv"><span>{{ t('Language') }}</span><span>{{ conversation.language || '—' }}</span></div>
          <div v-if="cost && cost.runs" class="kv"><span>{{ t('AI cost') }}</span><span :title="`${cost.promptTokens} + ${cost.completionTokens} tokens`">{{ usd(cost.cost) }} · {{ cost.runs }} {{ t('runs') }}</span></div>
          <div class="kv"><span>{{ t('Created') }}</span><span>{{ dateTime(conversation.createdAt) }}</span></div>
          <div v-if="csat.length" class="kv"><span>CSAT</span><span :title="csat[0].comment ?? ''">{{ csat[0].rating ? '★'.repeat(csat[0].rating) : t(`csat.${csat[0].status}`) }}</span></div>
          <div class="tags">
            <el-tag v-for="tag in conversation.tags" :key="tag" size="small" :closable="can('inbox.manage')" @close="setTags(conversation.tags.filter((x: string) => x !== tag))">{{ tag }}</el-tag>
            <el-input v-if="can('inbox.manage')" v-model="tagInput" size="small" :placeholder="t('+ tag')" style="width: 90px" @keydown.enter="addTag" @blur="addTag" />
          </div>
        </el-collapse-item>

        <el-collapse-item v-if="defs.length" :title="t('Attributes')" name="attrs">
          <div v-if="convDefs().length" class="muted small sub">{{ t('Conversation') }}</div>
          <AttributeList :defs="convDefs()" :values="conversation.customAttributes ?? {}" :editable="can('inbox.reply')" @save="(k, v) => saveAttribute('conversation', k, v)" />
          <div v-if="customerDefs().length" class="muted small sub">{{ t('Customer') }}</div>
          <AttributeList :defs="customerDefs()" :values="customer.customAttributes ?? {}" :editable="can('customers.write')" @save="(k, v) => saveAttribute('customer', k, v)" />
        </el-collapse-item>

        <el-collapse-item v-if="quotes?.connected" :title="t('Quotations')" name="quotations" class="quotations">
          <div class="row" style="justify-content: flex-end; margin-bottom: 6px">
            <el-button size="small" text :icon="Refresh" :loading="loadingQuotes" :disabled="!customer.email" @click="loadQuotations">{{ t('Refresh') }}</el-button>
          </div>
          <el-alert v-if="quotes.error" type="warning" :closable="false" :title="t('Quotations could not be loaded')" :description="quotes.error" style="margin-bottom: 8px" />
          <div v-else-if="!quotes.quotations.length" class="muted small">{{ customer.email ? t('No quotations for this customer.') : t('Quotations are shown for customers with a verified email only.') }}</div>
          <div v-for="q in quotes.quotations" :key="q.adminUrl ?? q.number" class="order">
            <div class="row">
              <b class="grow">{{ q.number }}</b>
              <span v-if="q.total">{{ money(q.total, q.currency) }}</span>
            </div>
            <div class="row small" style="flex-wrap: wrap; margin: 4px 0">
              <el-tag size="small" :type="quoteTag(q.status)">{{ t(`quotation.${q.status}`) }}</el-tag>
              <el-tag v-if="q.kind === 'sample'" size="small" type="info">{{ t('Samples') }}</el-tag>
            </div>
            <div class="muted small">{{ dateTime(q.createdAt) }}<template v-if="q.status === 'quoted' && q.validUntil"> · {{ t('valid until {date}', { date: q.validUntil }) }}</template></div>
            <a v-if="q.adminUrl" :href="q.adminUrl" target="_blank" rel="noopener noreferrer" class="small"><el-icon><Link /></el-icon> {{ t('Open in QuoteHound') }}</a>
          </div>
        </el-collapse-item>

        <el-collapse-item name="orders">
          <template #title>
            <span class="grow">{{ t('Orders') }} ({{ customer.orders.length }})</span>
          </template>
          <div class="row" style="justify-content: flex-end; margin-bottom: 6px">
            <el-button size="small" text :icon="Refresh" :loading="refreshing" :disabled="!customer.verified" @click="refreshOrders">{{ t('Refresh from store') }}</el-button>
          </div>
          <div v-if="!customer.orders.length" class="muted small">{{ customer.verified ? t('No orders found for this customer.') : t('Orders are shown for verified customers only.') }}</div>
          <div v-for="o in customer.orders" :key="o.id" class="order">
            <div class="row">
              <b class="grow">{{ o.number }}</b>
              <span>{{ money(o.total, o.currency) }}</span>
            </div>
            <div class="row small" style="flex-wrap: wrap; margin: 4px 0">
              <el-tag size="small" :type="o.status === 'cancelled' ? 'danger' : 'info'">{{ o.status }}</el-tag>
              <el-tag v-if="o.financialStatus" size="small" type="info">{{ o.financialStatus }}</el-tag>
              <el-tag v-if="o.fulfillmentStatus" size="small" :type="fulfillmentType(o.fulfillmentStatus)">{{ o.fulfillmentStatus }}</el-tag>
            </div>
            <div class="muted small">{{ dateTime(o.placedAt) }}</div>
            <ul class="lines small">
              <li v-for="(l, i) in o.lineItems.slice(0, 5)" :key="i">{{ l.quantity }} × {{ l.title }}</li>
            </ul>
            <div v-for="(tr, i) in o.tracking" :key="i" class="small">
              🚚 {{ tr.carrier }} <a v-if="tr.url" :href="tr.url" target="_blank" rel="noopener noreferrer">{{ tr.number }}</a><span v-else>{{ tr.number }}</span>
              <span v-if="tr.status && !shipments[tr.number]" class="muted"> · {{ tr.status }}</span>
              <div v-if="shipments[tr.number]" class="ship">
                <el-tag size="small" :type="shipTag(shipments[tr.number].state)">{{ t(`shipment.${shipments[tr.number].state}`) }}</el-tag>
                <span v-if="shipments[tr.number].lastEvent" class="muted">
                  {{ shipments[tr.number].lastEvent.description }}<template v-if="shipments[tr.number].lastEvent.location"> · {{ shipments[tr.number].lastEvent.location }}</template>
                  <template v-if="shipments[tr.number].lastEvent.time"> · {{ dateTime(shipments[tr.number].lastEvent.time) }}</template>
                </span>
                <span v-if="shipments[tr.number].estimatedDelivery && shipments[tr.number].state !== 'delivered'" class="muted"> · {{ t('expected {date}', { date: shipments[tr.number].estimatedDelivery.slice(0, 10) }) }}</span>
              </div>
            </div>
            <a v-if="o.adminUrl" :href="o.adminUrl" target="_blank" rel="noopener noreferrer" class="small"><el-icon><Link /></el-icon> {{ t('Open in store admin') }}</a>
          </div>
        </el-collapse-item>

        <el-collapse-item :title="t('Previous conversations')" name="history">
          <div v-for="c in customer.conversations.filter((x: any) => x.id !== conversation.id)" :key="c.id" class="hist" @click="router.push(`/inbox/${c.id}`)">
            <div class="row"><span class="grow ellipsis">#{{ c.number }} {{ c.subject }}</span><span class="muted small">{{ timeAgo(c.lastMessageAt) }}</span></div>
            <span class="pill">{{ t(`status.${c.status}`) }}</span>
          </div>
          <div v-if="customer.conversations.length <= 1" class="muted small">{{ t('None') }}</div>
        </el-collapse-item>

        <el-collapse-item :title="t('Contact')" name="contact">
          <div class="kv"><span>{{ t('Phone') }}</span><span>{{ customer.phone || '—' }}</span></div>
          <div class="kv"><span>{{ t('Customer since') }}</span><span>{{ dateTime(customer.createdAt) }}</span></div>
          <el-input v-model="note" type="textarea" :rows="3" :placeholder="t('Notes about this customer')" :disabled="!can('customers.write')" @blur="saveNote" />
          <div v-if="can('customers.write')" class="row" style="margin-top: 6px; flex-wrap: wrap; gap: 2px">
            <el-button size="small" text @click="merging = true; searchMerge()">{{ t('Merge this customer into…') }}</el-button>
            <el-button size="small" text @click="exportData">{{ t('Export data') }}</el-button>
            <el-button size="small" text type="danger" @click="erase">{{ t('Erase data') }}</el-button>
          </div>
        </el-collapse-item>
      </el-collapse>
    </template>
    <el-dialog v-model="merging" :title="t('Merge this customer into…')" width="460px" append-to-body>
      <p class="muted small">{{ t('Use this when the same person wrote from the chat and by email. Pick the customer to keep.') }}</p>
      <el-input v-model="mergeQ" :placeholder="t('Name, email or phone')" clearable @input="searchMerge" />
      <div v-for="h in mergeHits" :key="h.id" class="hit row" @click="mergeInto(h)">
        <span class="grow ellipsis">{{ h.name || t('Visitor') }} <span class="muted">{{ h.email }}</span></span>
        <el-button size="small" text type="primary">{{ t('Merge') }}</el-button>
      </div>
    </el-dialog>
  </aside>
</template>

<style scoped>
.plist { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; justify-content: flex-end; }
.ship { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin: 2px 0 4px 20px; }
.panel { width: 300px; border-left: 1px solid var(--ch-border); background: var(--ch-surface); overflow: auto; flex-shrink: 0; padding: 0 14px 20px; }
.who { padding: 16px 0 10px; border-bottom: 1px solid var(--ch-border); }
.name { font-weight: 600; font-size: 16px; }
.ok { color: #1a9e55; display: inline-flex; gap: 4px; align-items: center; }
.warn { color: #c27c0e; display: inline-flex; gap: 4px; align-items: center; }
.kv { display: flex; justify-content: space-between; align-items: center; padding: 4px 0; font-size: 13px; gap: 8px; }
.kv > span:first-child { color: var(--ch-muted); }
.tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
.order { border: 1px solid var(--ch-border); border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; }
.lines { margin: 4px 0; padding-left: 16px; }
.hit { padding: 8px 0; border-bottom: 1px solid var(--ch-border); cursor: pointer; }
.sub { margin-top: 6px; text-transform: uppercase; letter-spacing: .04em; font-size: 11px; }
.hist { padding: 6px 0; border-bottom: 1px solid var(--ch-border); cursor: pointer; font-size: 13px; }
:deep(.el-collapse-item__header) { background: transparent; font-weight: 600; }
:deep(.el-collapse-item__wrap) { background: transparent; }
@media (max-width: 1280px) {
  .panel { display: none; }
}
</style>
