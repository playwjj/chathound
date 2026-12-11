<script setup lang="ts">
import { useRouter } from 'vue-router';
import { loadSession } from '../session';
import { t } from '../i18n';
import TwoFactorSetup from '../components/TwoFactorSetup.vue';

const router = useRouter();
async function done() {
  await loadSession();
  router.replace('/inbox');
}
</script>

<template>
  <div class="wrap">
    <div class="card box">
      <h2>{{ t('Set up two-factor sign-in') }}</h2>
      <p class="muted">{{ t('Your administrator requires a second sign-in step for every agent.') }}</p>
      <TwoFactorSetup @done="done" />
    </div>
  </div>
</template>

<style scoped>
.wrap { min-height: 100%; display: flex; align-items: center; justify-content: center; padding: 16px; }
.box { width: 100%; max-width: 440px; display: flex; flex-direction: column; gap: 10px; }
h2 { margin: 0; font-size: 18px; }
p { margin: 0; }
</style>
