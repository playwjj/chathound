import { ref } from 'vue';
import en from './locales/en';
import zhCN from './locales/zh-CN';

/** English source strings are the keys; zh-CN maps them. Missing → English. {name} placeholders. */
const dictionaries: Record<string, Record<string, string>> = { 'zh-CN': zhCN };

export const LOCALES = [
  { code: 'en', label: 'English' },
  { code: 'zh-CN', label: '简体中文' },
];

function initial(): string {
  try {
    const saved = localStorage.getItem('chd.locale');
    if (saved) return saved;
  } catch {
    /* ignore */
  }
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
}

export const locale = ref(initial());
document.documentElement.lang = locale.value;

export function setLocale(code: string) {
  locale.value = code;
  try {
    localStorage.setItem('chd.locale', code);
  } catch {
    /* ignore */
  }
  document.documentElement.lang = code;
}

export function t(text: string, params?: Record<string, string | number>): string {
  let out = dictionaries[locale.value]?.[text] ?? en[text] ?? text;
  if (params) for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v));
  return out;
}
