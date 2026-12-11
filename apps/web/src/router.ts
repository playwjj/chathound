import { createRouter, createWebHistory } from 'vue-router';
import { session, loadSession, can } from './session';

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', component: () => import('./views/Login.vue'), meta: { public: true } },
    { path: '/rate/:token', component: () => import('./views/Rate.vue'), meta: { public: true } },
    { path: '/password', component: () => import('./views/ChangePassword.vue') },
    { path: '/two-factor', component: () => import('./views/TwoFactorRequired.vue') },
    {
      path: '/',
      component: () => import('./components/AppShell.vue'),
      children: [
        { path: '', redirect: '/inbox' },
        { path: 'inbox/:id?', name: 'inbox', component: () => import('./views/Inbox.vue'), meta: { perm: 'inbox.read' } },
        { path: 'customers', component: () => import('./views/Customers.vue'), meta: { perm: 'customers.read' } },
        { path: 'knowledge', component: () => import('./views/Knowledge.vue'), meta: { perm: 'kb.read' } },
        { path: 'reports', component: () => import('./views/Reports.vue'), meta: { perm: 'reports.read' } },
        { path: 'settings/:tab?', name: 'settings', component: () => import('./views/Settings.vue') },
        { path: 'profile', component: () => import('./views/Profile.vue') },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/inbox' },
  ],
});

router.beforeEach(async (to) => {
  if (to.meta.public) {
    if (to.path === '/login' && !session.loaded) await loadSession();
    return true;
  }
  if (!session.loaded) await loadSession();
  if (!session.me) return { path: '/login', query: { next: to.fullPath } };
  if (session.me.mustChangePassword && to.path !== '/password') return '/password';
  if (!session.me.mustChangePassword && session.me.twoFactor?.setupRequired && to.path !== '/two-factor') return '/two-factor';
  const perm = to.meta.perm as string | undefined;
  if (perm && !can(perm)) return to.path === '/inbox' ? '/profile' : '/inbox';
  return true;
});
