<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../../api';
import { t } from '../../i18n';
import { dateTime } from '../../format';

const router = useRouter();
const issues = ref<any[] | null>(null);
async function load() {
  issues.value = await api.get('/system/health');
}
onMounted(load);
</script>

<template>
  <div style="max-width: 860px">
    <div class="row" style="margin-bottom: 8px">
      <h1 class="grow" style="margin: 0">{{ t('System health') }}</h1>
      <el-button size="small" @click="load">{{ t('Check again') }}</el-button>
    </div>
    <p class="muted">{{ t('Problems that stop ChatHound from working well. Administrators with an email address also get them by email, at most once a day per problem.') }}</p>
    <el-result v-if="issues && !issues.length" icon="success" :title="t('Everything works')" />
    <div v-for="i in issues ?? []" :key="i.key" class="card issue" :class="i.severity">
      <div class="row">
        <el-tag size="small" :type="i.severity === 'error' ? 'danger' : 'warning'">{{ i.severity === 'error' ? t('Error') : t('Warning') }}</el-tag>
        <b class="grow">{{ i.title }}</b>
        <el-button size="small" @click="router.push(i.link)">{{ t('Fix') }}</el-button>
      </div>
      <div v-if="i.detail" class="small detail">{{ i.detail }}</div>
      <div class="small muted">{{ i.count > 1 ? t('{n} times', { n: i.count }) + ' · ' : '' }}{{ i.since ? t('since {time}', { time: dateTime(i.since) }) : '' }}</div>
    </div>
  </div>
</template>

<style scoped>
.issue { margin-bottom: 10px; border-left: 4px solid #e5a000; }
.issue.error { border-left-color: #e5484d; }
.detail { margin: 6px 0; font-family: ui-monospace, Menlo, monospace; word-break: break-word; }
</style>
