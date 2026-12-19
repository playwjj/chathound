<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api, errorText } from '../../api';
import { session } from '../../session';
import { t } from '../../i18n';

const channels = ref<any[]>([]);
const editing = ref<any>(null);
const form = reactive<any>({});
const secretShown = ref<string | null>(null);

async function load() {
  channels.value = await api.get('/channels', { storeId: session.storeId });
  if (!check.domain) {
    const addr = channels.value.find((c) => c.kind === 'email')?.settings?.address;
    if (addr?.includes('@')) check.domain = addr.split('@')[1];
  }
}
onMounted(load);

function edit(c?: any, kind?: 'email' | 'widget') {
  editing.value = c ?? { kind };
  const s = c?.settings ?? {};
  Object.assign(form, {
    name: c?.name ?? (kind === 'email' ? t('Support email') : t('Website chat')),
    isActive: c?.isActive ?? true,
    address: s.address ?? '',
    fromName: s.fromName ?? '',
    signature: s.signature ?? '',
    smtpHost: s.smtp?.host ?? '',
    smtpPort: s.smtp?.port ?? 587,
    smtpSecure: s.smtp?.secure ?? false,
    smtpUser: s.smtp?.username ?? '',
    smtpPassword: '',
    imapOn: !!s.imap,
    imapHost: s.imap?.host ?? '',
    imapPort: s.imap?.port ?? 993,
    imapSecure: s.imap?.secure ?? true,
    imapUser: s.imap?.username ?? '',
    imapMailbox: s.imap?.mailbox ?? 'INBOX',
    imapPassword: '',
    color: s.color ?? '#4f46e5',
    position: s.position ?? 'right',
    greeting: s.greeting ?? t('Hi! How can we help you today?'),
    allowedOrigins: (s.allowedOrigins ?? []).join('\n'),
    requireEmail: s.requireEmail ?? false,
    offlineMode: s.offlineMode ?? 'message',
    articleSuggestions: s.articleSuggestions ?? true,
    returnRequests: s.returnRequests ?? true,
    greetingRules: (s.greetingRules ?? []).map((r: any) => ({ ...r })),
  });
}

async function save() {
  const kind = editing.value.kind;
  const settings =
    kind === 'email'
      ? { address: form.address, fromName: form.fromName, signature: form.signature, smtp: form.smtpHost ? { host: form.smtpHost, port: Number(form.smtpPort), secure: form.smtpSecure, username: form.smtpUser } : null, imap: form.imapOn ? { host: form.imapHost, port: Number(form.imapPort), secure: form.imapSecure, username: form.imapUser, mailbox: form.imapMailbox } : null }
      : { color: form.color, position: form.position, greeting: form.greeting, allowedOrigins: form.allowedOrigins.split(/\s+/).filter(Boolean), requireEmail: form.requireEmail, offlineMode: form.offlineMode, articleSuggestions: form.articleSuggestions, returnRequests: form.returnRequests, greetingRules: form.greetingRules.filter((r: any) => r.path.trim() || r.greeting.trim()) };
  const secrets: Record<string, string> = {};
  if (form.smtpPassword) secrets.smtpPassword = form.smtpPassword;
  if (form.imapPassword) secrets.imapPassword = form.imapPassword;
  try {
    if (editing.value.id) {
      await api.patch(`/channels/${editing.value.id}`, { name: form.name, isActive: form.isActive, settings, secrets: Object.keys(secrets).length ? secrets : undefined });
    } else {
      const c = await api.post(`/stores/${session.storeId}/channels`, { kind, name: form.name, settings, secrets: Object.keys(secrets).length ? secrets : undefined });
      if (c.inboundSecret) secretShown.value = c.inboundSecret;
    }
    editing.value = null;
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function rotate(c: any) {
  await ElMessageBox.confirm(t('The current inbound secret stops working. Continue?'), { type: 'warning' });
  secretShown.value = (await api.post(`/channels/${c.id}/rotate-inbound-secret`)).inboundSecret;
}
async function testSmtp(c: any) {
  const r = await api.post(`/channels/${c.id}/test-smtp`);
  if (r.ok) ElMessage.success(t('SMTP connection works'));
  else ElMessage.error(r.error);
}
async function pollNow(c: any) {
  try {
    const r = await api.post(`/channels/${c.id}/poll-imap`);
    ElMessage.success(t('{n} new messages', { n: r.accepted ?? 0 }));
  } catch (e) {
    ElMessage.error(errorText(e));
  }
  await load();
}
// --- Deliverability self-check (SPF / DKIM / DMARC) ---
const check = reactive({ domain: '', selector: '' });
const report = ref<any>(null);
const checking = ref(false);
async function runCheck() {
  checking.value = true;
  try {
    report.value = await api.post('/email/deliverability-check', { domain: check.domain, selector: check.selector || undefined });
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    checking.value = false;
  }
}
const statusTag = (st: string) => (st === 'pass' ? 'success' : st === 'warn' ? 'warning' : st === 'missing' ? 'danger' : 'info');
const statusText = (st: string) => t(st === 'pass' ? 'Pass' : st === 'warn' ? 'Needs attention' : st === 'missing' ? 'Missing' : 'Not checked');
async function sendTest(c: any) {
  const { value } = await ElMessageBox.prompt(t('Send a test message through this channel to:'), t('Send test email'), {
    inputValue: session.me?.email ?? '',
    inputPattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    inputErrorMessage: t('Enter a valid email address'),
  }).catch(() => ({ value: null }));
  if (!value) return;
  const r = await api.post(`/channels/${c.id}/test-email`, { to: value }).catch((e: any) => ({ ok: false, error: errorText(e) }));
  if (r.ok) ElMessage.success(t('Test message sent to {to} — check the inbox (and spam folder).', { to: r.to }));
  else ElMessage.error(r.error);
}
// --- One-click widget install (Shopify / WooCommerce) ---
const installTab = ref<Record<string, string>>({});
function widgetParts(c: any) {
  const src = /src="([^"]+)"/.exec(c.snippet ?? '')?.[1] ?? '';
  const key = /data-channel="([^"]+)"/.exec(c.snippet ?? '')?.[1] ?? c.publicKey ?? '';
  return { src, key, base: src.replace(/\/widget\/widget\.js$/, '') };
}
/** Identity verification: the secret is shown once; the snippet signs the logged-in Shopify customer server-side. */
const identityShown = ref<Record<string, string>>({});
async function rotateIdentity(c: any) {
  if (c.secrets?.identitySecret) {
    const ok = await ElMessageBox.confirm(t('Generate a new identity secret? The old one stops working at once; update your store theme or plugin right after.'), { type: 'warning' }).catch(() => false);
    if (!ok) return;
  }
  try {
    const r = await api.post<{ identitySecret: string }>(`/channels/${c.id}/rotate-identity-secret`);
    identityShown.value = { ...identityShown.value, [c.id]: r.identitySecret };
    await load();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
function shopifyIdentity(c: any) {
  const secret = identityShown.value[c.id] ?? '<IDENTITY SECRET>';
  return [
    '{% if customer %}',
    "{% assign ch_expires = 'now' | date: '%s' | plus: 43200 %}",
    '{% assign ch_email = customer.email | downcase | strip %}',
    `{% capture ch_payload %}{{ ch_email }}:{{ ch_expires }}{% endcapture %}`,
    `<script>window.ChatHoundSettings = { identity: { email: {{ ch_email | json }}, name: {{ customer.name | json }}, expires: {{ ch_expires }}, identifierHash: "{{ ch_payload | hmac_sha256: '${secret}' }}" } };<${'/'}script>`,
    '{% endif %}',
    c.snippet,
  ].join('\n');
}
function copy(text: string) {
  void navigator.clipboard.writeText(text).then(() => ElMessage.success(t('Copied')));
}
</script>

<template>
  <div>
    <div class="row" style="margin-bottom: 16px">
      <h1 class="grow" style="margin: 0">{{ t('Channels') }}</h1>
      <el-button @click="edit(undefined, 'email')">{{ t('Add email') }}</el-button>
      <el-button type="primary" @click="edit(undefined, 'widget')">{{ t('Add website chat') }}</el-button>
    </div>
    <el-alert v-if="secretShown" type="success" :closable="true" style="margin-bottom: 12px" @close="secretShown = null">
      <template #title>{{ t('Inbound secret (shown once, copy it now):') }} <code>{{ secretShown }}</code> <el-button size="small" text @click="copy(secretShown!)">{{ t('Copy') }}</el-button></template>
    </el-alert>
    <div v-for="c in channels" :key="c.id" class="card ch">
      <div class="row">
        <b class="grow">{{ c.name }} <span class="pill">{{ c.kind === 'email' ? t('Email') : t('Website chat') }}</span> <el-tag v-if="!c.isActive" size="small" type="info">{{ t('Off') }}</el-tag></b>
        <el-button v-if="c.kind === 'email'" size="small" @click="testSmtp(c)">{{ t('Test SMTP') }}</el-button>
        <el-button v-if="c.kind === 'email'" size="small" @click="sendTest(c)">{{ t('Send test email') }}</el-button>
        <el-button v-if="c.kind === 'email'" size="small" @click="rotate(c)">{{ t('New inbound secret') }}</el-button>
        <el-button size="small" @click="edit(c)">{{ t('Edit') }}</el-button>
      </div>
      <template v-if="c.kind === 'email'">
        <div class="small muted" style="margin-top: 8px">{{ t('Support address') }}: {{ c.settings.address || '—' }} · SMTP: {{ c.settings.smtp?.host || t('not set') }} · IMAP: {{ c.settings.imap?.host || t('not set') }}</div>
        <div v-if="c.imapStatus" class="small" :class="c.imapStatus.error ? 'err' : 'muted'">
          IMAP {{ t('Last check') }}: {{ c.imapStatus.lastPollAt ? new Date(c.imapStatus.lastPollAt).toLocaleString() : '—' }}<span v-if="c.imapStatus.error"> · {{ c.imapStatus.error }}</span>
          <el-button size="small" text @click="pollNow(c)">{{ t('Check now') }}</el-button>
        </div>
        <div class="small" style="margin-top: 6px">{{ t('Forward incoming mail (raw message, Content-Type: message/rfc822) to') }}:</div>
        <div class="row"><code class="code grow">POST {{ c.inbound.url }}</code><el-button size="small" text @click="copy(c.inbound.url)">{{ t('Copy') }}</el-button></div>
        <div class="small muted">Authorization: Bearer &lt;{{ t('inbound secret') }}&gt;</div>
      </template>
      <template v-else>
        <el-tabs v-model="installTab[c.id]" style="margin-top: 8px">
          <el-tab-pane :label="t('Any website')" name="generic">
            <div class="small">{{ t('Paste this before </body> on your store theme:') }}</div>
            <div class="row"><code class="code grow">{{ c.snippet }}</code><el-button size="small" text @click="copy(c.snippet)">{{ t('Copy') }}</el-button></div>
          </el-tab-pane>
          <el-tab-pane label="Shopify" name="shopify">
            <ol class="small steps">
              <li>{{ t('In Shopify admin go to Online Store → Themes → Customize.') }}</li>
              <li>{{ t('Add a Custom liquid section (or App embeds → custom code) at the end of the page and paste this snippet:') }}</li>
            </ol>
            <div class="row"><code class="code grow">{{ c.snippet }}</code><el-button size="small" text @click="copy(c.snippet)">{{ t('Copy') }}</el-button></div>
            <div class="small muted">{{ t('Save and publish the theme; the chat bubble appears on every page. No Shopify app install needed.') }}</div>
          </el-tab-pane>
          <el-tab-pane :label="t('Identity verification')" name="identity">
            <p class="small">{{ t('Signed in on your store? The store signs the customer\'s email so the chat knows it is really them, and the assistant can answer order questions. Without it, an email typed in the chat is only a claim.') }}</p>
            <div class="row">
              <el-tag v-if="c.secrets?.identitySecret" type="success" size="small">{{ t('On') }}</el-tag>
              <el-tag v-else type="info" size="small">{{ t('Off') }}</el-tag>
              <el-button size="small" @click="rotateIdentity(c)">{{ c.secrets?.identitySecret ? t('New identity secret') : t('Turn on (generate secret)') }}</el-button>
            </div>
            <el-alert v-if="identityShown[c.id]" type="success" :closable="false" style="margin: 8px 0">
              <template #title>{{ t('Identity secret (shown once, copy it now):') }} <code>{{ identityShown[c.id] }}</code> <el-button size="small" text @click="copy(identityShown[c.id]!)">{{ t('Copy') }}</el-button></template>
            </el-alert>
            <div class="small" style="margin-top: 8px"><b>Shopify</b> · {{ t('Use this instead of the plain snippet (Liquid runs on Shopify\'s servers; the secret never reaches the browser):') }}</div>
            <div class="row"><pre class="code grow">{{ shopifyIdentity(c) }}</pre><el-button size="small" text @click="copy(shopifyIdentity(c))">{{ t('Copy') }}</el-button></div>
            <div class="small"><b>WooCommerce</b> · {{ t('Paste the secret into Settings → ChatHound → Identity secret (plugin 1.1 or later).') }}</div>
            <div class="small muted">{{ t('Other platforms: sign "<lowercased email>:<expires>" with HMAC-SHA256 on your server and set window.ChatHoundSettings = { identity: { email, expires, identifierHash } } before the snippet. Signatures may be valid for up to 31 days.') }}</div>
          </el-tab-pane>
          <el-tab-pane label="WooCommerce" name="woo">
            <ol class="small steps">
              <li>{{ t('Download the ChatHound widget plugin (single PHP file) from the project repository: integrations/woocommerce/ and upload it in WordPress → Plugins → Add New → Upload.') }}</li>
              <li>{{ t('Activate it, then open Settings → ChatHound and paste these two values:') }}</li>
            </ol>
            <div class="row"><span class="small muted" style="width: 130px">{{ t('ChatHound URL') }}</span><code class="code grow">{{ widgetParts(c).base }}</code><el-button size="small" text @click="copy(widgetParts(c).base)">{{ t('Copy') }}</el-button></div>
            <div class="row"><span class="small muted" style="width: 130px">{{ t('Channel key') }}</span><code class="code grow">{{ widgetParts(c).key }}</code><el-button size="small" text @click="copy(widgetParts(c).key)">{{ t('Copy') }}</el-button></div>
            <div class="small muted">{{ t('No plugin? The Any website snippet works in a Customizer footer / code-snippets plugin too.') }}</div>
          </el-tab-pane>
        </el-tabs>
      </template>
    </div>
    <el-empty v-if="!channels.length" :description="t('Add an email address or website chat to receive conversations.')" />

    <div class="card ch">
      <b>{{ t('Email deliverability check') }}</b>
      <p class="muted small">{{ t('Replies land in spam when SPF, DKIM or DMARC are missing. Check the DNS records of your sending domain here.') }}</p>
      <div class="row">
        <el-input v-model="check.domain" :placeholder="t('Sending domain, e.g. yourstore.com')" style="max-width: 320px" @keyup.enter="runCheck" />
        <el-input v-model="check.selector" :placeholder="t('DKIM selector (optional)')" style="max-width: 220px" @keyup.enter="runCheck" />
        <el-button type="primary" :loading="checking" :disabled="!check.domain" @click="runCheck">{{ t('Check DNS records') }}</el-button>
      </div>
      <template v-if="report">
        <div v-for="k in (['spf', 'dkim', 'dmarc'] as const)" :key="k" class="dns">
          <div class="row">
            <b style="text-transform: uppercase">{{ k }}</b>
            <el-tag size="small" :type="statusTag(report[k].status)">{{ statusText(report[k].status) }}</el-tag>
            <span v-if="k === 'dkim' && report.dkim.selector" class="muted small">{{ report.dkim.selector }}._domainkey.{{ report.domain }}</span>
          </div>
          <code v-if="report[k].record" class="code">{{ report[k].record }}</code>
          <div class="small muted">{{ t(report[k].hint) }}</div>
          <code v-if="report[k].suggestion" class="code">{{ report[k].suggestion }}</code>
        </div>
      </template>
    </div>

    <el-dialog :model-value="!!editing" :title="editing?.kind === 'email' ? t('Email channel') : t('Website chat')" width="620px" @close="editing = null">
      <el-form label-position="top">
        <el-form-item :label="t('Name')"><el-input v-model="form.name" /></el-form-item>
        <el-form-item v-if="editing?.id"><el-checkbox v-model="form.isActive">{{ t('Active') }}</el-checkbox></el-form-item>
        <template v-if="editing?.kind === 'email'">
          <el-form-item :label="t('Support address (customers write to it)')"><el-input v-model="form.address" placeholder="support@yourstore.com" /></el-form-item>
          <el-form-item :label="t('Sender name')"><el-input v-model="form.fromName" /></el-form-item>
          <el-form-item :label="t('Signature')"><el-input v-model="form.signature" type="textarea" :rows="2" /></el-form-item>
          <h4>{{ t('Outgoing mail (your SMTP server)') }}</h4>
          <div class="row">
            <el-form-item :label="t('Host')" class="grow"><el-input v-model="form.smtpHost" placeholder="smtp.example.com" /></el-form-item>
            <el-form-item :label="t('Port')" style="width: 90px"><el-input v-model="form.smtpPort" /></el-form-item>
            <el-form-item label="TLS" style="width: 60px"><el-switch v-model="form.smtpSecure" /></el-form-item>
          </div>
          <div class="row">
            <el-form-item :label="t('Username')" class="grow"><el-input v-model="form.smtpUser" /></el-form-item>
            <el-form-item :label="t('Password')" class="grow"><el-input v-model="form.smtpPassword" type="password" show-password :placeholder="editing?.secrets?.smtpPassword || ''" /></el-form-item>
          </div>
          <p class="muted small">{{ t('Set up SPF and DKIM for your domain with your mail provider so replies are delivered.') }}</p>
          <h4><el-checkbox v-model="form.imapOn">{{ t('Also fetch mail by IMAP (instead of or besides forwarding)') }}</el-checkbox></h4>
          <template v-if="form.imapOn">
            <div class="row">
              <el-form-item :label="t('Host')" class="grow"><el-input v-model="form.imapHost" placeholder="imap.example.com" /></el-form-item>
              <el-form-item :label="t('Port')" style="width: 90px"><el-input v-model="form.imapPort" /></el-form-item>
              <el-form-item label="TLS" style="width: 60px"><el-switch v-model="form.imapSecure" /></el-form-item>
            </div>
            <div class="row">
              <el-form-item :label="t('Username')" class="grow"><el-input v-model="form.imapUser" /></el-form-item>
              <el-form-item :label="t('Password')" class="grow"><el-input v-model="form.imapPassword" type="password" show-password :placeholder="editing?.secrets?.imapPassword || ''" /></el-form-item>
              <el-form-item :label="t('Folder')" style="width: 110px"><el-input v-model="form.imapMailbox" /></el-form-item>
            </div>
            <p class="muted small">{{ t('Checked every 2 minutes. The first check takes the last 3 days only; messages are left in the mailbox.') }}</p>
          </template>
        </template>
        <template v-else>
          <div class="row">
            <el-form-item :label="t('Brand color')"><el-color-picker v-model="form.color" /></el-form-item>
            <el-form-item :label="t('Position')">
              <el-radio-group v-model="form.position"><el-radio-button value="left">{{ t('Left') }}</el-radio-button><el-radio-button value="right">{{ t('Right') }}</el-radio-button></el-radio-group>
            </el-form-item>
          </div>
          <el-form-item :label="t('Greeting')"><el-input v-model="form.greeting" /></el-form-item>
          <el-form-item :label="t('Greetings on specific pages')">
            <div class="grules">
              <p class="muted small">{{ t('The first rule that matches the page address wins; other pages get the greeting above.') }}</p>
              <div v-for="(r, i) in form.greetingRules" :key="i" class="grule">
                <el-select v-model="r.match" size="small" style="width: 130px">
                  <el-option value="contains" :label="t('Path contains')" />
                  <el-option value="prefix" :label="t('Path starts with')" />
                </el-select>
                <el-input v-model="r.path" size="small" placeholder="/products/" style="width: 160px" maxlength="200" />
                <el-input v-model="r.greeting" size="small" :placeholder="t('Greeting')" maxlength="500" class="grow" />
                <el-button size="small" text type="danger" :aria-label="t('Remove')" @click="form.greetingRules.splice(i, 1)">✕</el-button>
              </div>
              <el-button v-if="form.greetingRules.length < 20" size="small" @click="form.greetingRules.push({ match: 'contains', path: '', greeting: '' })">{{ t('Add page rule') }}</el-button>
            </div>
          </el-form-item>
          <el-form-item><el-checkbox v-model="form.requireEmail">{{ t('Ask for an email before chatting') }}</el-checkbox></el-form-item>
          <el-form-item><el-checkbox v-model="form.articleSuggestions">{{ t('Suggest help center articles before the visitor starts a chat') }}</el-checkbox></el-form-item>
          <el-form-item><el-checkbox v-model="form.returnRequests">{{ t('Offer the return or exchange form') }}</el-checkbox></el-form-item>
          <el-form-item :label="t('Outside business hours')">
            <el-radio-group v-model="form.offlineMode"><el-radio value="message">{{ t('Collect a message and email') }}</el-radio><el-radio value="hide">{{ t('Hide the widget') }}</el-radio></el-radio-group>
          </el-form-item>
          <el-form-item :label="t('Allowed websites (one origin per line, empty = any)')"><el-input v-model="form.allowedOrigins" type="textarea" :rows="2" placeholder="https://yourstore.com" /></el-form-item>
        </template>
      </el-form>
      <template #footer>
        <el-button @click="editing = null">{{ t('Cancel') }}</el-button>
        <el-button type="primary" @click="save">{{ t('Save') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.grules { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.grule { display: flex; gap: 6px; align-items: center; }
.grule .grow { flex: 1; }
pre.code { white-space: pre-wrap; word-break: break-all; margin: 4px 0; }
.ch { margin-bottom: 12px; }
.code { display: block; background: var(--ch-surface-2); padding: 6px 8px; border-radius: 6px; font-family: ui-monospace, Menlo, monospace; font-size: 12px; overflow-x: auto; white-space: nowrap; }
h4 { margin: 8px 0; }
.err { color: #e5484d; }
.dns { margin-top: 12px; display: flex; flex-direction: column; gap: 4px; }
.dns .code { white-space: pre-wrap; word-break: break-all; }
.steps { margin: 4px 0 8px; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; }
</style>
