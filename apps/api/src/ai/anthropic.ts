import Anthropic from '@anthropic-ai/sdk';
import { external } from '../common/http.js';
import { ProviderError, type ChatMessage, type ChatResult, type ModelEndpoint, type ToolSpec } from './provider.js';

export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';

/** Models that accept server-side refusal fallbacks ("default" routing). */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

/** List prices (USD per 1M tokens) the console offers when a Claude model is picked. */
export const CLAUDE_PRICES: Record<string, { input: number; output: number }> = {
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-fable-5-2': { input: 8, output: 40 },
};

const clients = new Map<string, Anthropic>();

function client(ep: ModelEndpoint): Anthropic {
  const key = `${ep.baseUrl}|${ep.apiKey}`;
  let c = clients.get(key);
  if (!c) {
    c = new Anthropic({
      apiKey: ep.apiKey,
      baseURL: ep.baseUrl || ANTHROPIC_BASE_URL,
      // Through the shared hook, so tests can fake the API and nothing bypasses it.
      fetch: (url, init) => external.fetch(url as string, init as RequestInit),
      maxRetries: 2,
    });
    clients.set(key, c);
  }
  return c;
}

type Block = Anthropic.Beta.BetaContentBlockParam;

/**
 * Chat messages (OpenAI shape, used across the app) to the Messages API:
 * system messages become the top-level system prompt, tool results go back
 * as tool_result blocks in one user turn, and an assistant turn Claude wrote
 * is replayed exactly as received (thinking blocks included, as required).
 */
export function toAnthropic(messages: ChatMessage[], json: boolean) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content ?? '');
  if (json) system.push('Reply with one JSON object only, no other text.');
  const out: Anthropic.Beta.BetaMessageParam[] = [];
  const push = (role: 'user' | 'assistant', blocks: Block[]) => {
    const last = out[out.length - 1];
    if (last && last.role === role && Array.isArray(last.content)) (last.content as Block[]).push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id ?? '', content: m.content ?? '' }]);
    } else if (m.role === 'assistant') {
      if (m.anthropicContent) {
        out.push({ role: 'assistant', content: m.anthropicContent as Block[] });
        continue;
      }
      const blocks: Block[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const c of m.tool_calls ?? []) {
        let input: unknown = {};
        try {
          input = JSON.parse(c.function.arguments || '{}');
        } catch {
          /* keep {} */
        }
        blocks.push({ type: 'tool_use', id: c.id, name: c.function.name, input });
      }
      if (blocks.length) push('assistant', blocks);
    } else {
      push('user', [{ type: 'text', text: m.content ?? '' }]);
    }
  }
  return { system: system.join('\n\n'), messages: out };
}

function toTools(tools: ToolSpec[]): Anthropic.Beta.BetaTool[] {
  return tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters as Anthropic.Beta.BetaTool.InputSchema }));
}

export async function anthropicChat(
  ep: ModelEndpoint,
  messages: ChatMessage[],
  opts: { tools?: ToolSpec[]; json?: boolean; maxTokens?: number; timeoutMs?: number },
): Promise<ChatResult> {
  const { system, messages: msgs } = toAnthropic(messages, !!opts.json);
  const fallback = FALLBACK_MODELS.has(ep.model);
  let res: Anthropic.Beta.BetaMessage;
  try {
    res = await client(ep).beta.messages.create(
      {
        model: ep.model,
        // Thinking counts against max_tokens and current models always think, so the
        // app's small caps (sized for answer text) would cut answers off. Only
        // tokens actually produced are billed.
        max_tokens: Math.max(opts.maxTokens ?? 0, 16000),
        ...(system && { system }),
        messages: msgs,
        ...(opts.tools?.length && { tools: toTools(opts.tools) }),
        // Caches the stable prefix (system prompt, tools, earlier turns) automatically.
        cache_control: { type: 'ephemeral' },
        // A policy decline is re-run on a fallback model inside the same call.
        ...(fallback && { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }),
      } as Anthropic.Beta.MessageCreateParamsNonStreaming,
      { timeout: opts.timeoutMs ?? 120_000 },
    );
  } catch (e) {
    if (e instanceof Anthropic.APIError) {
      const detail = (e.error as any)?.error?.message ?? e.message;
      throw new ProviderError(`Claude API: ${detail}`, e.status ?? 0);
    }
    throw new ProviderError(`Cannot reach the Claude API: ${e instanceof Error ? e.message : e}`);
  }
  const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
  const calls = res.content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, type: 'function' as const, function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }] : []));
  return {
    message: { role: 'assistant', content: text || null, ...(calls.length && { tool_calls: calls }), anthropicContent: res.content },
    usage: {
      // Cached reads and writes are input too (priced differently; the estimate counts them at the input price).
      prompt: Number(res.usage.input_tokens ?? 0) + Number(res.usage.cache_read_input_tokens ?? 0) + Number(res.usage.cache_creation_input_tokens ?? 0),
      completion: Number(res.usage.output_tokens ?? 0),
    },
    // 'refusal' means the whole chain declined: callers treat it like no usable answer.
    finishReason: res.stop_reason === 'end_turn' ? 'stop' : res.stop_reason === 'tool_use' ? 'tool_calls' : res.stop_reason === 'max_tokens' ? 'length' : (res.stop_reason ?? null),
  };
}
