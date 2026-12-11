/**
 * CSV for spreadsheets: UTF-8 with BOM (Excel shows non-Latin text), quoted
 * cells, and cells starting with = + - @ prefixed with ' so a spreadsheet
 * never runs customer-supplied text as a formula.
 */
export function toCsv(header: string[], rows: Array<Array<unknown>>): string {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
