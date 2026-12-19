import { reactive } from 'vue';
import { disablePush } from './push';
import { api } from './api';

export interface Me {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  language: string;
  availability: 'online' | 'away';
  storeIds: string[] | null;
  notifications: { emailOnMention: boolean; emailOnAssign: boolean };
  mustChangePassword: boolean;
  twoFactor: { policy: 'off' | 'optional' | 'required'; enabled: boolean; setupRequired: boolean };
  permissions: string[];
}

export interface Store {
  id: string;
  name: string;
  timezone: string;
  defaultLanguage: string;
  businessHours: { enabled: boolean; days: Record<string, Array<{ start: string; end: string }>> };
  autoReply: { acknowledge: { enabled: boolean; text: string }; outsideHours: { enabled: boolean; text: string }; csat: { enabled: boolean; delayMinutes: number; text: string }; sla: { enabled: boolean; minutes: number; priority: 'high' | 'urgent' | null; assignTo: string | null }; autoAssign: { enabled: boolean } };
}

export const session = reactive<{ me: Me | null; loaded: boolean; stores: Store[]; storeId: string }>({
  me: null,
  loaded: false,
  stores: [],
  storeId: localStorage.getItem('chd.store') ?? '',
});

export async function loadSession(): Promise<Me | null> {
  try {
    session.me = await api.get<Me>('/auth/me');
    if (!session.me.mustChangePassword && !session.me.twoFactor?.setupRequired) await loadStores();
  } catch {
    session.me = null;
  }
  session.loaded = true;
  return session.me;
}

export async function loadStores() {
  session.stores = await api.get<Store[]>('/stores');
  if (!session.stores.some((s) => s.id === session.storeId)) setStore(session.stores[0]?.id ?? '');
}

export function setStore(id: string) {
  session.storeId = id;
  try {
    localStorage.setItem('chd.store', id);
  } catch {
    /* private mode */
  }
}

export function can(permission: string): boolean {
  const p = session.me?.permissions ?? [];
  return p.includes('*') || p.includes(permission);
}

export async function logout() {
  await disablePush().catch(() => {});
  await api.post('/auth/logout').catch(() => {});
  session.me = null;
}
