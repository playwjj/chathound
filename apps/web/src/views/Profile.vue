<script setup lang="ts">
import { reactive } from 'vue';
import { ElMessage } from 'element-plus';
import { api, errorText } from '../api';
import { session } from '../session';
import { t, LOCALES, setLocale, locale } from '../i18n';
import { themeMode, setTheme } from '../theme';
import { ref } from 'vue';
import { ElMessageBox } from 'element-plus';
import { loadSession } from '../session';
import TwoFactorSetup from '../components/TwoFactorSetup.vue';

const settingUp = ref(false);
async function refresh2fa() {
  settingUp.value = false;
  await loadSession();
}
async function setNotify(key: 'emailOnMention' | 'emailOnAssign', v: boolean) {
  try {
    session.me = await api.patch('/auth/me', { [key]: v });
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function disable2fa() {
  const { value } = await ElMessageBox.prompt(t('Enter your password to turn two-factor sign-in off'), { inputType: 'password' });
  try {
    await api.post('/auth/two-factor/disable', { password: value });
    await loadSession();
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}

const form = reactive({ displayName: session.me?.displayName ?? '', email: session.me?.email ?? '', language: locale.value });
const pw = reactive({ current: '', next: '' });

async function save() {
  try {
    session.me = await api.patch('/auth/me', { displayName: form.displayName, email: form.email || undefined, language: form.language });
    setLocale(form.language);
    ElMessage.success(t('Saved'));
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
async function changePassword() {
  try {
    await api.put('/auth/password', { currentPassword: pw.current, newPassword: pw.next });
    pw.current = pw.next = '';
    ElMessage.success(t('Password changed'));
  } catch (e) {
    ElMessage.error(errorText(e));
  }
}
</script>

<template>
  <div class="page">
    <h1>{{ t('Profile') }}</h1>
    <div class="card" style="max-width: 520px">
      <el-form label-position="top">
        <el-form-item :label="t('Display name')"><el-input v-model="form.displayName" /></el-form-item>
        <el-form-item :label="t('Email address')"><el-input v-model="form.email" /></el-form-item>
        <el-form-item :label="t('Language')">
          <el-select v-model="form.language"><el-option v-for="l in LOCALES" :key="l.code" :label="l.label" :value="l.code" /></el-select>
        </el-form-item>
        <el-form-item :label="t('Theme')">
          <el-radio-group :model-value="themeMode" @update:model-value="setTheme($event as any)">
            <el-radio-button value="system">{{ t('System') }}</el-radio-button>
            <el-radio-button value="light">{{ t('Light') }}</el-radio-button>
            <el-radio-button value="dark">{{ t('Dark') }}</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-button type="primary" @click="save">{{ t('Save') }}</el-button>
      </el-form>
    </div>
    <div class="card" style="max-width: 520px; margin-top: 16px">
      <h3 style="margin-top: 0">{{ t('Email notifications') }}</h3>
      <p v-if="!session.me?.email" class="muted small">{{ t('Add your email above to receive notifications.') }}</p>
      <el-checkbox :model-value="session.me?.notifications?.emailOnMention" :disabled="!session.me?.email" @update:model-value="setNotify('emailOnMention', !!$event)">{{ t('When someone @mentions me in a note') }}</el-checkbox>
      <br />
      <el-checkbox :model-value="session.me?.notifications?.emailOnAssign" :disabled="!session.me?.email" @update:model-value="setNotify('emailOnAssign', !!$event)">{{ t('When a conversation is assigned to me') }}</el-checkbox>
    </div>
    <div v-if="session.me?.twoFactor && session.me.twoFactor.policy !== 'off'" class="card" style="max-width: 520px; margin-top: 16px">
      <h3 style="margin-top: 0">{{ t('Two-factor sign-in') }}</h3>
      <template v-if="session.me.twoFactor.enabled">
        <p>{{ t('On: sign-in asks for a code from your authenticator app.') }}</p>
        <el-button v-if="session.me.twoFactor.policy !== 'required'" @click="disable2fa">{{ t('Turn off') }}</el-button>
      </template>
      <template v-else>
        <TwoFactorSetup v-if="settingUp" @done="refresh2fa" />
        <el-button v-else type="primary" @click="settingUp = true">{{ t('Set up') }}</el-button>
      </template>
    </div>
    <div class="card" style="max-width: 520px; margin-top: 16px">
      <h3 style="margin-top: 0">{{ t('Change password') }}</h3>
      <el-form label-position="top">
        <el-form-item :label="t('Current password')"><el-input v-model="pw.current" type="password" show-password /></el-form-item>
        <el-form-item :label="t('New password')"><el-input v-model="pw.next" type="password" show-password /></el-form-item>
        <el-button @click="changePassword">{{ t('Change password') }}</el-button>
      </el-form>
    </div>
  </div>
</template>
