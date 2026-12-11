import { ref } from 'vue';

/** light / dark / system. Element Plus dark variables switch on html.dark. */
export type ThemeMode = 'light' | 'dark' | 'system';

function read(): ThemeMode {
  try {
    return (localStorage.getItem('chd.theme') as ThemeMode) || 'system';
  } catch {
    return 'system';
  }
}

export const themeMode = ref<ThemeMode>(read());
const media = window.matchMedia('(prefers-color-scheme: dark)');

export function applyTheme() {
  const dark = themeMode.value === 'dark' || (themeMode.value === 'system' && media.matches);
  document.documentElement.classList.toggle('dark', dark);
}

export function setTheme(mode: ThemeMode) {
  themeMode.value = mode;
  try {
    localStorage.setItem('chd.theme', mode);
  } catch {
    /* ignore */
  }
  applyTheme();
}

media.addEventListener('change', applyTheme);
