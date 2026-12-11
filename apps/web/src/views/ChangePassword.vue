<script setup lang="ts">
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { api, errorText } from '../api';
import { loadSession } from '../session';
import { t } from '../i18n';

const router = useRouter();
const current = ref('');
const next = ref('');
const busy = ref(false);

async function submit() {
  busy.value = true;
  try {
    await api.put('/auth/password', { currentPassword: current.value, newPassword: next.value });
    const me = await loadSession();
    ElMessage.success(t('Password changed'));
    router.replace(me?.twoFactor?.setupRequired ? '/two-factor' : '/inbox');
  } catch (e) {
    ElMessage.error(errorText(e));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="wrap">
    <form class="card box" @submit.prevent="submit">
      <h2>{{ t('Choose a new password') }}</h2>
      <p class="muted">{{ t('At least 10 characters with letters and digits.') }}</p>
      <el-input v-model="current" type="password" show-password :placeholder="t('Current password')" autocomplete="current-password" />
      <el-input v-model="next" type="password" show-password :placeholder="t('New password')" autocomplete="new-password" />
      <el-button type="primary" native-type="submit" :loading="busy">{{ t('Save') }}</el-button>
    </form>
  </div>
</template>

<style scoped>
.wrap { min-height: 100%; display: flex; align-items: center; justify-content: center; padding: 16px; }
.box { width: 100%; max-width: 380px; display: flex; flex-direction: column; gap: 12px; }
h2 { margin: 0; font-size: 18px; }
p { margin: 0; }
</style>
