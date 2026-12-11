import { locale, t } from './i18n';

export function timeAgo(d: string | Date | null | undefined): string {
  if (!d) return '';
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return t('now');
  if (s < 3600) return t('{n}m', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n}h', { n: Math.floor(s / 3600) });
  if (s < 86400 * 30) return t('{n}d', { n: Math.floor(s / 86400) });
  return new Date(d).toLocaleDateString(locale.value);
}

export function dateTime(d: string | Date | null | undefined): string {
  return d ? new Date(d).toLocaleString(locale.value, { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

export function money(amount: string | number | null, currency?: string | null): string {
  if (amount === null || amount === undefined || amount === '') return '';
  try {
    return new Intl.NumberFormat(locale.value, { style: 'currency', currency: currency || 'USD' }).format(Number(amount));
  } catch {
    return `${amount} ${currency ?? ''}`;
  }
}

export function usd(n: number): string {
  return `$${n < 1 ? n.toFixed(4) : n.toFixed(2)}`;
}

export function initials(name: string | null | undefined): string {
  const s = (name ?? '?').trim();
  if (/[一-鿿]/.test(s)) return s.slice(-2);
  return s.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

/** Stable pastel color from a string (avatars). */
export function hue(s: string): string {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 55% 55%)`;
}
