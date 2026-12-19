/**
 * Page-rule greetings: the widget greets differently on matching pages. Pure and
 * dependency-free: the API validates rules with it and the widget bundles it to
 * pick the greeting on the visitor's page (the first matching rule wins).
 */
export interface GreetingRule {
  /** contains: the path contains `path`; prefix: the path starts with it. Case-insensitive. */
  match: 'contains' | 'prefix';
  path: string;
  greeting: string;
}

export const MAX_GREETING_RULES = 20;

export function greetingFor(rules: GreetingRule[] | undefined, pathname: string, fallback: string): string {
  let p = pathname.toLowerCase();
  try {
    p = decodeURIComponent(p);
  } catch {
    /* keep it encoded */
  }
  for (const r of rules ?? []) {
    const q = r.path.toLowerCase();
    if (!q) continue;
    if (r.match === 'prefix' ? p.startsWith(q) : p.includes(q)) return r.greeting;
  }
  return fallback;
}

/** Cleans rules from settings input; throws a message for the first bad one. */
export function normaliseGreetingRules(input: unknown): GreetingRule[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new Error('greetingRules is a list');
  if (input.length > MAX_GREETING_RULES) throw new Error(`At most ${MAX_GREETING_RULES} greeting rules`);
  return input.map((r, i) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const match = o.match ?? 'contains';
    if (match !== 'contains' && match !== 'prefix') throw new Error(`Greeting rule ${i + 1}: match is contains or prefix`);
    const path = String(o.path ?? '').trim();
    const greeting = String(o.greeting ?? '').trim();
    if (!path || path.length > 200) throw new Error(`Greeting rule ${i + 1}: path is 1–200 characters`);
    if (!greeting || greeting.length > 500) throw new Error(`Greeting rule ${i + 1}: greeting is 1–500 characters`);
    return { match, path, greeting };
  });
}
