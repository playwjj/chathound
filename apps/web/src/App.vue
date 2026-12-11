<script setup lang="ts">
import { computed } from 'vue';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import en from 'element-plus/es/locale/lang/en';
import { locale } from './i18n';

const epLocale = computed(() => (locale.value === 'zh-CN' ? zhCn : en));
</script>

<template>
  <el-config-provider :locale="epLocale">
    <router-view :key="locale" />
  </el-config-provider>
</template>
