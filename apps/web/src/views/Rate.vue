<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api, errorText } from '../api';
import { t } from '../i18n';

/** Public page from the CSAT email: one click to rate, optional comment. */
const route = useRoute();
const token = route.params.token as string;
const info = ref<{ storeName: string; rating: number | null; comment: string | null; answered: boolean } | null>(null);
const error = ref('');
const rating = ref(0);
const comment = ref('');
const saved = ref(false);

onMounted(async () => {
  try {
    info.value = await api.get(`/csat/${token}`);
    rating.value = info.value!.rating ?? Number(route.query.r ?? 0);
    comment.value = info.value!.comment ?? '';
    saved.value = info.value!.answered;
  } catch (e) {
    error.value = errorText(e);
  }
});

async function submit(r = rating.value) {
  rating.value = r;
  try {
    info.value = await api.post(`/csat/${token}`, { rating: r, comment: comment.value || undefined });
    saved.value = true;
  } catch (e) {
    error.value = errorText(e);
  }
}
const faces = ['😞', '🙁', '😐', '🙂', '😄'];
</script>

<template>
  <div class="rate">
    <div class="card box">
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <template v-else-if="info">
        <h2>{{ t('How did {store} do?', { store: info.storeName }) }}</h2>
        <div class="faces" role="radiogroup">
          <button v-for="(f, i) in faces" :key="i" :class="{ on: rating === i + 1 }" :aria-label="`${i + 1}/5`" @click="submit(i + 1)">{{ f }}</button>
        </div>
        <el-input v-model="comment" type="textarea" :rows="3" :placeholder="t('Anything to add? (optional)')" />
        <el-button type="primary" :disabled="!rating" @click="submit()">{{ saved ? t('Update') : t('Send') }}</el-button>
        <p v-if="saved" class="thanks">{{ t('Thank you for your feedback!') }}</p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.rate { min-height: 100%; display: flex; align-items: center; justify-content: center; padding: 16px; }
.box { width: 100%; max-width: 420px; display: flex; flex-direction: column; gap: 14px; text-align: center; }
h2 { margin: 0; font-size: 18px; }
.faces { display: flex; justify-content: center; gap: 8px; }
.faces button { font-size: 34px; background: none; border: 2px solid transparent; border-radius: 12px; padding: 4px 8px; cursor: pointer; filter: grayscale(0.6); }
.faces button.on, .faces button:hover { border-color: var(--ch-brand); filter: none; }
.thanks { margin: 0; color: #1a9e55; }
</style>
