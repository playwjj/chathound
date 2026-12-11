/**
 * The three-tier guardrail. This is code, not configuration: merchants can
 * switch tier A intents off, never add new ones. Widening tier A is a
 * product release.
 *
 * A (auto-reply): factual questions answered from tool results or the
 *   knowledge base; unverifiable → hand over to a human.
 * B (draft): product / sizing / general questions; agent sends with one click.
 * C (draft only): money, promises, complaints; sending always needs a human.
 */
export type Tier = 'A' | 'B' | 'C';

export const INTENTS = {
  order_status: { tier: 'A', description: 'Where is my order / has it shipped / order state' },
  order_tracking: { tier: 'A', description: 'Tracking number, carrier, delivery progress' },
  shipping_policy: { tier: 'A', description: 'Shipping times, costs, regions (store policy)' },
  return_policy: { tier: 'A', description: 'How returns/exchanges work (store policy, not a request to refund)' },
  store_info: { tier: 'A', description: 'Business hours, contact details, payment methods (store facts)' },
  product_question: { tier: 'B', description: 'Product features, materials, availability, compatibility' },
  sizing: { tier: 'B', description: 'Size or fit advice' },
  general: { tier: 'B', description: 'Other pre- or after-sales questions' },
  greeting: { tier: 'B', description: 'Greetings, thanks, small talk without a question' },
  refund_request: { tier: 'C', description: 'Wants money back, refund status for a specific order' },
  cancellation: { tier: 'C', description: 'Wants to cancel or change an order / address' },
  discount_request: { tier: 'C', description: 'Asks for a discount, coupon, price match' },
  compensation: { tier: 'C', description: 'Damaged/missing/wrong item, asks for replacement or compensation' },
  complaint: { tier: 'C', description: 'Angry, threatens chargeback/review, escalation' },
  delivery_promise: { tier: 'C', description: 'Wants a guaranteed delivery date or other commitment' },
  spam: { tier: 'C', description: 'Spam, marketing, unrelated' },
} as const satisfies Record<string, { tier: Tier; description: string }>;

export type Intent = keyof typeof INTENTS;
export const INTENT_NAMES = Object.keys(INTENTS) as Intent[];
export const TIER_A_INTENTS = INTENT_NAMES.filter((i) => INTENTS[i].tier === 'A');

/** Below this classification confidence a tier is lowered toward humans. */
export const MIN_CONFIDENCE = 0.75;

export function isIntent(v: unknown): v is Intent {
  return typeof v === 'string' && v in INTENTS;
}

/**
 * The tier a message gets. Uncertainty always moves toward humans:
 * A with low confidence becomes B; unknown intents are B; tier C never moves up.
 */
export function tierFor(intent: string, confidence: number, minConfidence = MIN_CONFIDENCE): Tier {
  if (!isIntent(intent)) return 'B';
  const base = INTENTS[intent].tier;
  if (base === 'A' && confidence < Math.max(MIN_CONFIDENCE, minConfidence)) return 'B';
  return base;
}

export interface AutoSendCheck {
  tier: Tier;
  intent: string;
  /** Merchant switch: tier A auto-replies on, and this intent not switched off. */
  autoReplyEnabled: boolean;
  disabledIntents: string[];
  /** Source ids the model cited. */
  citations: string[];
  /** Source ids actually returned by tools/retrieval in this run. */
  availableSources: string[];
  handoff: boolean;
  /** A human agent answered recently: leave the conversation to them. */
  humanActive: boolean;
}

/** Null when the answer may go out without a human; else the reason it may not. */
export function autoSendBlocker(c: AutoSendCheck): string | null {
  if (c.tier !== 'A') return `tier ${c.tier} needs a human`;
  if (!TIER_A_INTENTS.includes(c.intent as Intent)) return 'intent is not on the auto-reply list';
  if (!c.autoReplyEnabled) return 'auto-replies are switched off';
  if (c.disabledIntents.includes(c.intent)) return `auto-replies are switched off for ${c.intent}`;
  if (c.humanActive) return 'an agent is handling this conversation';
  if (c.handoff) return 'the AI could not verify the answer';
  const valid = c.citations.filter((s) => c.availableSources.includes(s));
  if (!valid.length) return 'the answer cites no verified source';
  if (valid.length !== c.citations.length) return 'the answer cites sources that were not provided';
  return null;
}
