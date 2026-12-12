import { metrics } from '../common/metrics.js';
import { external } from '../common/http.js';
import { anthropicChat } from './anthropic.js';

/**
 * OpenAI-compatible client (OpenAI, gateways, Workers AI, Ollama...): base
 * URL + key + model. Only the endpoints we need: chat completions (with
 * tools) and embeddings.
 */
export interface ModelEndpoint {
  /** 'openai' = OpenAI-compatible (default); 'anthropic' = native Claude Messages API. */
  kind?: 'openai' | 'anthropic';
  baseUrl: string;
  apiKey: string;
  model: string;
  /** USD per 1M tokens, for the cost estimate. */
  inputPrice?: number;
  outputPrice?: number;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
  /** Claude's own content blocks for this assistant turn, replayed unchanged on the next request. */
  anthropicContent?: unknown[];
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatResult {
  message: ChatMessage;
  usage: { prompt: number; completion: number };
  finishReason: string | null;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

function url(baseUrl: string, path: string) {
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}

async function post(ep: ModelEndpoint, path: string, body: unknown, timeoutMs: number, attempts = 3): Promise<any> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let res: Response;
    try {
      res = await external.fetch(url(ep.baseUrl, path), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(ep.apiKey && { authorization: `Bearer ${ep.apiKey}` }) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      lastErr = new ProviderError(`Cannot reach the model endpoint: ${e instanceof Error ? e.message : e}`);
      await new Promise((r) => setTimeout(r, 500 * attempt));
      continue;
    }
    const data = (await res.json().catch(() => null)) as any;
    if (res.ok) return data;
    const msg = data?.error?.message ?? data?.message ?? `HTTP ${res.status}`;
    if ((res.status === 429 || res.status >= 500) && attempt < attempts) {
      lastErr = new ProviderError(`Model provider: ${msg}`, res.status);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
      continue;
    }
    throw new ProviderError(`Model provider: ${msg}`, res.status);
  }
  throw lastErr;
}

export async function chat(
  ep: ModelEndpoint,
  messages: ChatMessage[],
  opts: { tools?: ToolSpec[]; json?: boolean; temperature?: number; maxTokens?: number; timeoutMs?: number } = {},
): Promise<ChatResult> {
  if (ep.kind === 'anthropic') return metrics.timeAi('anthropic', 'chat', () => anthropicChat(ep, messages, opts));
  return metrics.timeAi('openai', 'chat', () => openaiChat(ep, messages, opts));
}

async function openaiChat(
  ep: ModelEndpoint,
  messages: ChatMessage[],
  opts: { tools?: ToolSpec[]; json?: boolean; temperature?: number; maxTokens?: number; timeoutMs?: number },
): Promise<ChatResult> {
  const data = await post(
    ep,
    '/chat/completions',
    {
      model: ep.model,
      messages: messages.map(({ anthropicContent: _a, ...m }) => m),
      temperature: opts.temperature ?? 0.2,
      ...(opts.maxTokens && { max_tokens: opts.maxTokens }),
      ...(opts.tools?.length && { tools: opts.tools, tool_choice: 'auto' }),
      ...(opts.json && { response_format: { type: 'json_object' } }),
    },
    opts.timeoutMs ?? 60_000,
  );
  const choice = data?.choices?.[0];
  if (!choice?.message) throw new ProviderError('Model provider returned no answer');
  return {
    message: { role: 'assistant', content: choice.message.content ?? null, tool_calls: choice.message.tool_calls },
    usage: { prompt: Number(data.usage?.prompt_tokens ?? 0), completion: Number(data.usage?.completion_tokens ?? 0) },
    finishReason: choice.finish_reason ?? null,
  };
}

export async function embed(
  ep: ModelEndpoint,
  input: string[],
  opts: { timeoutMs?: number; attempts?: number } = {},
): Promise<{ vectors: number[][]; tokens: number }> {
  if (ep.kind === 'anthropic') throw new ProviderError('Claude has no embeddings API: use an OpenAI-compatible embedding endpoint');
  const data = await metrics.timeAi('openai', 'embed', () =>
    post(ep, '/embeddings', { model: ep.model, input }, opts.timeoutMs ?? 60_000, opts.attempts ?? 3),
  );
  const rows = (data?.data ?? []) as Array<{ index: number; embedding: number[] }>;
  if (rows.length !== input.length) throw new ProviderError('Embedding endpoint returned the wrong number of vectors');
  rows.sort((a, b) => a.index - b.index);
  return { vectors: rows.map((r) => r.embedding), tokens: Number(data.usage?.prompt_tokens ?? data.usage?.total_tokens ?? 0) };
}

export function cost(ep: ModelEndpoint, prompt: number, completion: number): number {
  return ((ep.inputPrice ?? 0) * prompt + (ep.outputPrice ?? 0) * completion) / 1_000_000;
}

/** First JSON object in a model answer (models sometimes wrap it in prose or fences). */
export function parseJsonAnswer<T>(text: string | null): T | null {
  if (!text) return null;
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}
