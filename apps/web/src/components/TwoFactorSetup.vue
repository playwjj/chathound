<script setup lang="ts">
import { onMounted, ref } from 'vue';
import QRCode from 'qrcode';
import { ElMessage } from 'element-plus';
import { api, errorText } from '../api';
import { t } from '../i18n';

const emit = defineEmits<{ done: [] }>();
const secret = ref('');
const qr = ref('');
const code = ref('');
const busy = ref(false);

onMounted(async () => {
  try {
    const r = await api.post<{ secret: string; otpauthUrl: string }>('/auth/two-factor/setup');
    secret.value = r.secret;
    qr.value = await QRCode.toDataURL(r.otpauthUrl, { margin: 1, width: 200 });
  } catch (e) {
    ElMessage.error(errorText(e));
  }
});

async function enable() {
  busy.value = true;
  try {
    await api.post('/auth/two-factor/enable', { code: code.value });
    ElMessage.success(t('Two-factor sign-in is on'));
    emit('done');
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="setup">
    <p>{{ t('Scan this QR code with an authenticator app (Google Authenticator, 1Password, Authy…), then enter the 6-digit code.') }}</p>
    <img v-if="qr" :src="qr" alt="QR" width="200" height="200" />
    <p class="muted small">{{ t('Or enter this key manually:') }} <code>{{ secret }}</code></p>
    <div class="row">
      <el-input v-model="code" maxlength="6" inputmode="numeric" autocomplete="one-time-code" :placeholder="t('6-digit code')" style="width: 160px" @keydown.enter="enable" />
      <el-button type="primary" :loading="busy" :disabled="code.length !== 6" @click="enable">{{ t('Turn on') }}</el-button>
    </div>
  </div>
</template>

<style scoped>
.setup { display: flex; flex-direction: column; gap: 10px; }
img { border-radius: 8px; background: #fff; padding: 6px; }
p { margin: 0; }
</style>
