<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { ChatDotRound, User, Reading, DataLine, Setting, Moon, Sunny, Search } from '@element-plus/icons-vue';
import { session, can, logout, setStore } from '../session';
import { t, setLocale, LOCALES, locale } from '../i18n';
import { themeMode, setTheme } from '../theme';
import { initials, hue } from '../format';
import { api } from '../api';
import NotificationBell from './NotificationBell.vue';
import CommandPalette from './CommandPalette.vue';
import GettingStarted from './GettingStarted.vue';
import SetupWizard from './SetupWizard.vue';
const openPalette = () => window.dispatchEvent(new Event('chd:palette'));
const paletteKey = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';

const router = useRouter();
const route = useRoute();
const nav = computed(() =>
  [
    { to: '/inbox', icon: ChatDotRound, label: t('Inbox'), perm: 'inbox.read' },
    { to: '/customers', icon: User, label: t('Customers'), perm: 'customers.read' },
    { to: '/knowledge', icon: Reading, label: t('Knowledge base'), perm: 'kb.read' },
    { to: '/reports', icon: DataLine, label: t('Reports'), perm: 'reports.read' },
    { to: '/settings', icon: Setting, label: t('Settings'), perm: '' },
  ].filter((n) => !n.perm || can(n.perm)),
);
const health = ref<{ errors: number; warnings: number } | null>(null);
async function checkHealth() {
  if (!can('stores.manage')) return;
  health.value = await api.get('/system/health/summary').catch(() => null);
}
onMounted(() => {
  void checkHealth();
  healthTimer = setInterval(checkHealth, 5 * 60_000);
});
let healthTimer: ReturnType<typeof setInterval> | undefined;
onBeforeUnmount(() => clearInterval(healthTimer));
const currentStore = computed(() => session.stores.find((s) => s.id === session.storeId));
const active = (to: string) => route.path.startsWith(to);

async function signOut() {
  await logout();
  router.push('/login');
}
async function setAvailability(v: 'online' | 'away') {
  session.me = await api.patch('/auth/me', { availability: v });
}
function onCommand(cmd: string) {
  if (cmd === 'online' || cmd === 'away') void setAvailability(cmd);
  else if (cmd === 'logout') void signOut();
  else if (cmd === 'profile') router.push('/profile');
  else if (cmd.startsWith('lang:')) setLocale(cmd.slice(5));
}
</script>

<template>
  <div class="shell">
    <nav class="rail">
      <img class="logo" src="/logo-mark.png" alt="ChatHound" title="ChatHound" />
      <el-dropdown v-if="session.stores.length > 1" trigger="click" placement="right-start" @command="setStore">
        <div class="store" :title="t('Store') + ': ' + (currentStore?.name ?? '')">{{ initials(currentStore?.name) }}</div>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item v-for="s in session.stores" :key="s.id" :command="s.id" :disabled="s.id === session.storeId">{{ s.name }}</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
      <router-link v-for="n in nav" :key="n.to" :to="n.to" class="rail-item" :class="{ active: active(n.to) }" :title="n.label">
        <el-icon :size="20"><component :is="n.icon" /></el-icon>
        <span>{{ n.label }}</span>
      </router-link>
      <div class="grow" />
      <GettingStarted v-if="can('stores.manage')" />
      <button v-if="can('inbox.read')" class="rail-item" :title="`${t('Search')} (${paletteKey})`" :aria-label="t('Search')" @click="openPalette">
        <el-icon :size="18"><Search /></el-icon>
      </button>
      <NotificationBell v-if="can('inbox.read')" />
      <button class="rail-item" :title="t('Theme')" @click="setTheme(themeMode === 'dark' ? 'light' : 'dark')">
        <el-icon :size="18"><Moon v-if="themeMode !== 'dark'" /><Sunny v-else /></el-icon>
      </button>
      <el-dropdown trigger="click" placement="right-end" @command="onCommand">
        <div class="me avatar" :style="{ background: hue(session.me?.username ?? '') }" :title="session.me?.availability === 'away' ? t('Away') : t('Online')">
          {{ initials(session.me?.displayName) }}<span class="dot" :class="session.me?.availability === 'away' ? 'away' : 'online'" />
        </div>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item disabled>{{ session.me?.displayName }}</el-dropdown-item>
            <el-dropdown-item command="online" divided :disabled="session.me?.availability !== 'away'">● {{ t('Online') }}</el-dropdown-item>
            <el-dropdown-item command="away" :disabled="session.me?.availability === 'away'">○ {{ t('Away (no auto-assigned conversations)') }}</el-dropdown-item>
            <el-dropdown-item command="profile" divided>{{ t('Profile') }}</el-dropdown-item>
            <el-dropdown-item v-for="l in LOCALES" :key="l.code" :command="`lang:${l.code}`" :disabled="locale === l.code">{{ l.label }}</el-dropdown-item>
            <el-dropdown-item command="logout" divided>{{ t('Sign out') }}</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </nav>
    <main class="main">
      <div v-if="health?.errors && !route.path.startsWith('/settings/health')" class="health-bar" @click="router.push('/settings/health')">
        ⚠ {{ t('{n} problem(s) need attention — open System health', { n: health.errors }) }}
      </div>
      <router-view v-if="session.stores.length || route.path.startsWith('/settings') || route.path === '/profile'" :key="session.storeId" />
      <div v-else class="page">
        <el-empty :description="t('No store yet. Create one in Settings → Stores to start.')">
          <el-button v-if="can('stores.manage')" type="primary" @click="router.push('/settings/stores')">{{ t('Create a store') }}</el-button>
        </el-empty>
      </div>
    </main>
    <CommandPalette v-if="can('inbox.read')" />
    <SetupWizard v-if="can('stores.manage')" />
  </div>
</template>

<style>
/* Unscoped: rail buttons also live in child components (bell, checklist). */
.rail .rail-item { width: 60px; padding: 8px 0; border-radius: 8px; color: var(--ch-rail-text); text-decoration: none; display: flex; flex-direction: column; align-items: center; gap: 3px; font-size: 10px; background: none; border: 0; cursor: pointer; text-align: center; line-height: 1.2; }
.rail .rail-item:hover { color: #fff; background: rgba(255, 255, 255, 0.06); }
.rail .rail-item.active { color: #fff; background: rgba(255, 255, 255, 0.12); }
</style>

<style scoped>
.shell { display: flex; height: 100%; }
.rail { width: 72px; background: var(--ch-rail); display: flex; flex-direction: column; align-items: center; padding: 12px 0; gap: 4px; flex-shrink: 0; }
.logo { width: 38px; height: 38px; object-fit: contain; margin-bottom: 12px; }
.me { cursor: pointer; margin-top: 8px; position: relative; }
.dot { position: absolute; right: -1px; bottom: -1px; width: 10px; height: 10px; border-radius: 50%; border: 2px solid var(--ch-rail); }
.dot.online { background: #22c55e; }
.dot.away { background: #9ca3af; }
.main { flex: 1; min-width: 0; position: relative; height: 100%; display: flex; flex-direction: column; }
.main > :not(.health-bar) { flex: 1 1 0; min-height: 0; height: auto !important; }
.health-bar { background: #fdecec; color: #b42318; padding: 6px 16px; font-size: 13px; cursor: pointer; flex: 0 0 auto; }
html.dark .health-bar { background: #3a1616; color: #ff9b91; }
.store { width: 36px; height: 28px; border-radius: 6px; border: 1px solid #374151; color: #e5e7eb; font-size: 11px; display: flex; align-items: center; justify-content: center; cursor: pointer; margin-bottom: 8px; }
@media (max-width: 720px) {
  .rail { width: 56px; }
  .rail-item span { display: none; }
}
</style>
