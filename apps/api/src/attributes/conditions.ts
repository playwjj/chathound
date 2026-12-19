import { invalid } from '../common/errors.js';

/**
 * Conditions on custom attribute values, shared by the conversation list
 * (and saved views, which reuse it) and automation rules.
 *
 *   eq / ne     equal / not equal (ne also matches records without a value)
 *   set / unset has a value / has none
 *   gt / lt     greater / less: numbers, or dates (YYYY-MM-DD)
 *
 * As a query parameter: `attr=<target>.<key>:<op>[:<value>]`, e.g.
 * `attr=customer.plan:eq:gold`, `attr=conversation.refund_amount:gt:100`.
 */
export const ATTR_OPS = ['eq', 'ne', 'set', 'unset', 'gt', 'lt'] as const;
export type AttrOp = (typeof ATTR_OPS)[number];

export interface AttrCondition {
  target: 'conversation' | 'customer';
  key: string;
  op: AttrOp;
  value?: string | number | boolean;
}

const KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX = 10;

/** Checked and normalised; throws 422 with a readable message. */
export function cleanCondition(raw: unknown): AttrCondition {
  const c = raw as Partial<AttrCondition> | null;
  if (!c || typeof c !== 'object') throw invalid('Attribute condition must be an object');
  if (c.target !== 'conversation' && c.target !== 'customer') throw invalid('Attribute condition target is conversation or customer');
  if (typeof c.key !== 'string' || !KEY_RE.test(c.key)) throw invalid('Attribute condition key is not valid');
  if (!ATTR_OPS.includes(c.op as AttrOp)) throw invalid(`Attribute condition op is one of ${ATTR_OPS.join(', ')}`);
  const out: AttrCondition = { target: c.target, key: c.key, op: c.op as AttrOp };
  if (c.op === 'set' || c.op === 'unset') return out;
  const v = c.value;
  if (v === undefined || v === null || v === '') throw invalid(`Attribute condition "${c.key} ${c.op}" needs a value`);
  if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') throw invalid('Attribute condition value is text, a number or true/false');
  if (typeof v === 'string' && v.length > 200) throw invalid('Attribute condition value is too long');
  if ((c.op === 'gt' || c.op === 'lt') && !(typeof v === 'number' || (typeof v === 'string' && (DATE_RE.test(v) || Number.isFinite(Number(v)))))) {
    throw invalid(`"${c.key} ${c.op}" compares numbers or dates (YYYY-MM-DD)`);
  }
  out.value = v;
  return out;
}

export function cleanConditions(raw: unknown): AttrCondition[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw invalid('Attribute conditions are a list');
  if (raw.length > MAX) throw invalid(`At most ${MAX} attribute conditions`);
  return raw.map(cleanCondition);
}

/** `customer.plan:eq:gold` → condition. The value is everything after the second colon. */
export function parseConditionParam(s: string): AttrCondition {
  const m = /^(conversation|customer)\.([a-z][a-z0-9_]{0,63}):([a-z]+)(?::([\s\S]*))?$/.exec(s);
  if (!m) throw invalid(`Attribute filter "${s.slice(0, 80)}" is not <target>.<key>:<op>[:<value>]`);
  return cleanCondition({ target: m[1], key: m[2], op: m[3], value: m[4] });
}

export function conditionParam(c: AttrCondition): string {
  return `${c.target}.${c.key}:${c.op}${c.value !== undefined ? `:${c.value}` : ''}`;
}

const asText = (v: unknown) => (typeof v === 'boolean' ? String(v) : typeof v === 'number' ? String(v) : String(v ?? ''));
const isNumeric = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));

function equal(actual: unknown, expected: unknown) {
  if (actual === undefined || actual === null) return false;
  if (isNumeric(actual) && isNumeric(expected)) return Number(actual) === Number(expected);
  return asText(actual).toLowerCase() === asText(expected).toLowerCase();
}

/** In memory, for automation rules. */
export function conditionMatches(c: AttrCondition, values: Record<string, unknown>): boolean {
  const v = values[c.key];
  const has = v !== undefined && v !== null && v !== '';
  switch (c.op) {
    case 'set':
      return has;
    case 'unset':
      return !has;
    case 'eq':
      return has && equal(v, c.value);
    case 'ne':
      return !has || !equal(v, c.value);
    case 'gt':
    case 'lt': {
      if (!has) return false;
      if (typeof c.value === 'string' && DATE_RE.test(c.value)) return c.op === 'gt' ? asText(v) > c.value : asText(v) < c.value;
      if (!isNumeric(v)) return false;
      return c.op === 'gt' ? Number(v) > Number(c.value) : Number(v) < Number(c.value);
    }
  }
}

/** Rows of the attribute_index table for a record's values (text lowercased, numbers also as numbers). */
export function indexRows(target: string, recordId: string, values: Record<string, unknown>) {
  return Object.entries(values)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([key, v]) => ({ target, record_id: recordId, key, value_text: String(v).toLowerCase().slice(0, 191), value_num: indexNumber(v) }));
}

export function indexNumber(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && Math.abs(n) < 1e24 ? n : null;
}

export const isDateValue = (v: unknown): v is string => typeof v === 'string' && DATE_RE.test(v);
