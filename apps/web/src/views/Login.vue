<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, errorText } from '../api';
import { loadSession } from '../session';
import { t } from '../i18n';

const route = useRoute();
const router = useRouter();
const username = ref('');
const password = ref('');
const error = ref('');
const busy = ref(false);
const challenge = ref('');
const code = ref('');
const demo = ref<{ username: string; password: string } | null>(null);

onMounted(async () => {
  try {
    const r = await api.get('/demo-info');
    if (r.demoMode) {
      demo.value = { username: r.username, password: r.password };
      username.value = r.username;
      password.value = r.password;
    }
  } catch {
    /* not a demo instance */
  }
});

async function submit() {
  busy.value = true;
  error.value = '';
  try {
    const r = challenge.value
      ? await api.post('/auth/login/second-factor', { challenge: challenge.value, code: code.value })
      : await api.post('/auth/login', { username: username.value, password: password.value });
    if (r.twoFactorRequired) {
      challenge.value = r.challenge;
      return;
    }
    const me = await loadSession();
    router.replace(me?.mustChangePassword ? '/password' : me?.twoFactor?.setupRequired ? '/two-factor' : ((route.query.next as string) || '/inbox'));
  } catch (e) {
    error.value = errorText(e);
    if ((e as { code?: string }).code === 'challenge_expired') {
      challenge.value = '';
      code.value = '';
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="login">
    <form class="card box" @submit.prevent="submit">
      <div class="brand"><img class="logo" src="/logo-mark.png" alt="" /> ChatHound</div>
      <p class="muted">{{ t('Sign in to your helpdesk') }}</p>
      <el-alert v-if="demo" type="info" :closable="false" show-icon :title="t('Read-only demo')" :description="`${t('Demo account')}: ${demo.username} / ${demo.password} — ${t('look around freely; changes are disabled.')}`" />
      <template v-if="!challenge">
        <el-input v-model="username" :placeholder="t('Username')" autocomplete="username" size="large" />
        <el-input v-model="password" type="password" show-password :placeholder="t('Password')" autocomplete="current-password" size="large" />
      </template>
      <template v-else>
        <p>{{ t('Enter the 6-digit code from your authenticator app.') }}</p>
        <el-input v-model="code" maxlength="6" inputmode="numeric" autocomplete="one-time-code" size="large" :placeholder="t('6-digit code')" autofocus />
      </template>
      <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
      <el-button type="primary" size="large" native-type="submit" :loading="busy" :disabled="challenge ? code.length !== 6 : !username || !password">{{ t('Sign in') }}</el-button>
    </form>
  </div>
</template>

<style scoped>
.login { min-height: 100%; display: flex; align-items: center; justify-content: center; padding: 16px; }
.box { width: 100%; max-width: 360px; display: flex; flex-direction: column; gap: 14px; padding: 28px; }
.brand { font-size: 20px; font-weight: 700; display: flex; align-items: center; gap: 10px; }
.logo { width: 40px; height: 40px; object-fit: contain; }
p { margin: 0; }
</style>
