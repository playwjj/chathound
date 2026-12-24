<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, errorText } from '../../api';
import { session } from '../../session';
import { t } from '../../i18n';
import { dateTime } from '../../format';

const conns = ref<any[]>([]);
const adding = ref(false);
const busy = ref(false);
const form = reactive({ platform: 'shopify', baseUrl: '', accessToken: '', clientId: '', clientSecret: '', webhookSecret: '', consumerKey: '', consumerSecret: '', apiToken: '' });

async function load() {
  conns.value = await api.get('/commerce-connections', { storeId: session.storeId });
}
onMounted(async () => {
  await load();
  const s = await api.get<{ provider: string | null; apiKey: string | null }>(`/stores/${session.storeId}/shipment-tracking`).catch(() => null);
  if (s) Object.assign(ship, { provider: s.provider ?? '', apiKey: s.apiKey ?? '' });
});

// --- Shipment status (17TRACK / AfterShip, the store's own account) ---
const ship = reactive({ provider: '' as string, apiKey: '', testNumber: '' });
const shipBusy = ref(false);
const shipResult = ref<any>(null);
async function saveShipping() {
  shipBusy.value = true;
  try {
    const r = await api.put<{ provider: string | null; apiKey: string | null }>(`/stores/${session.storeId}/shipment-tracking`, { provider: ship.provider || null, ...(ship.provider && { apiKey: ship.apiKey }) });
    Object.assign(ship, { provider: r.provider ?? '', apiKey: r.apiKey ?? '' });
    ElMessage.success(t('Saved'));
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    shipBusy.value = false;
  }
}
async function testShipping() {
  shipBusy.value = true;
  shipResult.value = null;
  try {
    shipResult.value = await api.post(`/stores/${session.storeId}/shipment-tracking/test`, { number: ship.testNumber.trim() });
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    shipBusy.value = false;
  }
}

async function add() {
  busy.value = true;
  const credentials = form.platform === 'cataloghound' || form.platform === 'quotehound' ? { apiToken: form.apiToken } : form.platform === 'shopify' ? Object.fromEntries(Object.entries({ accessToken: form.accessToken, clientId: form.clientId, clientSecret: form.clientSecret, webhookSecret: form.webhookSecret }).filter(([, v]) => v)) : { consumerKey: form.consumerKey, consumerSecret: form.consumerSecret };
  try {
    await api.post(`/stores/${session.storeId}/commerce-connections`, { platform: form.platform, baseUrl: form.baseUrl, credentials });
    adding.value = false;
    ElMessage.success(t('Connected. The first sync is running.'));
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    busy.value = false;
  }
}
async function sync(c: any) {
  await api.post(`/commerce-connections/${c.id}/sync`);
  ElMessage.success(t('Sync started'));
}
async function hooks(c: any) {
  try {
    const r = await api.post(`/commerce-connections/${c.id}/register-webhooks`);
    ElMessage.success(r.results.join(', '));
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function togglePause(c: any) {
  await api.patch(`/commerce-connections/${c.id}`, { status: c.status === 'active' ? 'paused' : 'active' });
  await load();
}
async function remove(c: any) {
  await ElMessageBox.confirm(t('Remove this connection and its order snapshots? Orders in the store are not touched.'), { type: 'warning' });
  await api.del(`/commerce-connections/${c.id}`);
  await load();
}
</script>

<template>
  <div>
    <div class="row" style="margin-bottom: 8px">
      <h1 class="grow" style="margin: 0">{{ t('Store connections') }}</h1>
      <el-button type="primary" @click="adding = true">{{ t('Connect a store') }}</el-button>
    </div>
    <p class="muted">{{ t('ChatHound reads orders, customers and products (read-only) so agents and the AI see real order data. It never changes orders.') }}</p>
    <div v-for="c in conns" :key="c.id" class="card" style="margin-bottom: 12px">
      <div class="row">
        <b class="grow">{{ c.name }} <span class="pill">{{ c.platform }}</span> <el-tag v-if="c.status !== 'active'" size="small" type="info">{{ t('Paused') }}</el-tag></b>
        <el-button size="small" @click="sync(c)">{{ t('Sync now') }}</el-button>
        <el-button v-if="c.platform !== 'quotehound'" size="small" @click="hooks(c)">{{ t('Register webhooks') }}</el-button>
        <el-button size="small" @click="togglePause(c)">{{ c.status === 'active' ? t('Pause') : t('Resume') }}</el-button>
        <el-button size="small" type="danger" text @click="remove(c)">{{ t('Remove') }}</el-button>
      </div>
      <div class="small muted" style="margin-top: 6px">{{ c.baseUrl }} · {{ t('Last sync') }}: {{ c.lastSyncAt ? dateTime(c.lastSyncAt) : '—' }}</div>
      <div v-if="c.platform !== 'quotehound'" class="small muted">Webhook: <code>{{ c.webhookUrl }}</code></div>
      <el-alert v-if="c.lastError" :title="c.lastError.replace(/^Warning: /, '')" :type="c.lastError.startsWith('Warning: ') ? 'warning' : 'error'" :closable="false" style="margin-top: 8px" />
    </div>
    <el-empty v-if="!conns.length" :description="t('No store connected yet.')" />
    <el-dialog v-model="adding" :title="t('Connect a store')" width="560px">
      <el-form label-position="top">
        <el-form-item :label="t('Platform')">
          <el-radio-group v-model="form.platform"><el-radio-button value="shopify">Shopify</el-radio-button><el-radio-button value="woocommerce">WooCommerce</el-radio-button><el-radio-button value="cataloghound">CatalogHound</el-radio-button><el-radio-button value="quotehound">QuoteHound</el-radio-button></el-radio-group>
        </el-form-item>
        <template v-if="form.platform === 'shopify'">
          <el-form-item :label="t('Store address')"><el-input v-model="form.baseUrl" placeholder="your-store.myshopify.com" /></el-form-item>
          <el-form-item :label="t('Admin API access token (custom app)')"><el-input v-model="form.accessToken" type="password" show-password placeholder="shpat_…" /></el-form-item>
          <p class="muted small">{{ t('Use either the Admin API access token or the app client ID and secret.') }}</p>
          <div class="row">
            <el-form-item :label="t('Client ID (renews tokens automatically)')" class="grow"><el-input v-model="form.clientId" /></el-form-item>
            <el-form-item :label="t('Client secret')" class="grow"><el-input v-model="form.clientSecret" type="password" show-password /></el-form-item>
          </div>
          <el-form-item :label="t('API secret key (verifies webhooks)')"><el-input v-model="form.webhookSecret" type="password" show-password /></el-form-item>
          <p class="muted small">{{ t('In Shopify admin: Settings → Apps → Develop apps → create an app with read_orders, read_customers and read_products scopes.') }}</p>
        </template>
        <template v-else-if="form.platform === 'cataloghound'">
          <el-form-item :label="t('CatalogHound URL')"><el-input v-model="form.baseUrl" placeholder="https://pim.yourcompany.com" /></el-form-item>
          <el-form-item :label="t('API token')"><el-input v-model="form.apiToken" type="password" show-password placeholder="chk_…" /></el-form-item>
          <p class="muted small">{{ t('Create a token in CatalogHound (Settings → API tokens) with catalog.read, inventory.read, orders.read and customers.read; add webhooks.manage to let ChatHound register its webhook. Published products with prices and stock go to the knowledge base; orders from every channel CatalogHound syncs show up for customers.') }}</p>
        </template>
        <template v-else-if="form.platform === 'quotehound'">
          <el-form-item :label="t('QuoteHound URL')"><el-input v-model="form.baseUrl" placeholder="https://www.yourcompany.com" /></el-form-item>
          <el-form-item :label="t('API token')"><el-input v-model="form.apiToken" type="password" show-password /></el-form-item>
          <p class="muted small">{{ t('Set CHATHOUND_TOKEN on the QuoteHound server to a random text of at least 32 characters and enter the same here. Agents then see the latest quotations of customers with a verified email. QuoteHound is told the email, number, channel and start of their conversations with a link, never the subject or text.') }}</p>
        </template>
        <template v-else>
          <el-form-item :label="t('Site URL')"><el-input v-model="form.baseUrl" placeholder="https://yourstore.com" /></el-form-item>
          <el-form-item label="Consumer key"><el-input v-model="form.consumerKey" placeholder="ck_…" /></el-form-item>
          <el-form-item label="Consumer secret"><el-input v-model="form.consumerSecret" type="password" show-password placeholder="cs_…" /></el-form-item>
          <p class="muted small">{{ t('In WooCommerce: Settings → Advanced → REST API → add a key with Read permission.') }}</p>
        </template>
      </el-form>
      <template #footer>
        <el-button @click="adding = false">{{ t('Cancel') }}</el-button>
        <el-button type="primary" :loading="busy" @click="add">{{ t('Connect') }}</el-button>
      </template>
    </el-dialog>

    <div class="card" style="margin-top: 16px">
      <h3 style="margin-top: 0">{{ t('Shipment status') }}</h3>
      <p class="muted small">{{ t('Show where a parcel is (in transit, out for delivery, delivered) in the sidebar, and let the AI answer “where is my order” with it. Uses your own 17TRACK or AfterShip account; only tracking numbers and carrier names are sent to it. Answers are cached for an hour.') }}</p>
      <div class="row" style="gap: 8px; flex-wrap: wrap">
        <el-select v-model="ship.provider" style="width: 160px" :placeholder="t('Off')" clearable>
          <el-option value="17track" label="17TRACK" />
          <el-option value="aftership" label="AfterShip" />
        </el-select>
        <el-input v-if="ship.provider" v-model="ship.apiKey" type="password" show-password :placeholder="t('API key')" style="max-width: 280px" />
        <el-button type="primary" :loading="shipBusy" @click="saveShipping">{{ t('Save') }}</el-button>
      </div>
      <div v-if="ship.provider" class="row" style="gap: 8px; margin-top: 8px">
        <el-input v-model="ship.testNumber" :placeholder="t('A tracking number to test')" style="max-width: 280px" />
        <el-button :disabled="!ship.testNumber.trim()" :loading="shipBusy" @click="testShipping">{{ t('Test') }}</el-button>
        <span v-if="shipResult" class="small">{{ t(`shipment.${shipResult.state}`) }}<span v-if="shipResult.lastEvent" class="muted"> · {{ shipResult.lastEvent.description }}<template v-if="shipResult.lastEvent.location">, {{ shipResult.lastEvent.location }}</template></span></span>
      </div>
    </div>
  </div>
</template>
