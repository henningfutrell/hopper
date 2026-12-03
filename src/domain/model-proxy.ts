// The model proxy's reading (issue #3108, design.md "Usage events"): a pass-through proxy on the hopper's own URL that a
// harness reaches through its own base URL setting, for a harness whose per-call data or served model cannot be had from its
// log, its print-mode answer or the usage receiver (opencode: its events name no model). The harness's own sign-in goes
// through unchanged and the hopper keeps no key; the hopper calls no model itself. This module says which providers the
// proxy carries, which sign-ins it carries, and reads one provider answer as one model call: counts and identifiers only,
// never the text of a prompt or an answer. Pure.
import { ident, isoTime, type UsageCall } from './usage-events.ts';

/** The proxy's routes, on the hopper's own URL (src/http/job-model-proxy.ts): `/job/model/<provider>/<the provider's path>`. */
export const JOB_MODEL_PATH = '/job/model';
/** The variable that gives a job the proxy's URL, when the proxy is on for a harness. */
export const MODEL_PROXY_URL_VARIABLE = 'HOPPER_MODEL_PROXY_URL';
/** The variable that names the harnesses the proxy is on for, comma-separated: an executor uses it only when it names its own. */
export const MODEL_PROXY_HARNESSES_VARIABLE = 'HOPPER_MODEL_PROXY_HARNESSES';
/** The header that carries the job's proxy token: the harness's own `authorization` is its sign-in, and goes on unchanged. */
export const MODEL_PROXY_TOKEN_HEADER = 'x-hopper-job-token';

/** The proxy's URL under a hopper URL `base`. */
export const modelProxyUrl = (base: string): string => `${base.replace(/\/+$/, '')}${JOB_MODEL_PATH}`;
/** A job's proxy variables under the hopper URL `base`, while the proxy is on for harnesses `on`; none while it is on for none. */
export const modelProxyVars = (base: string, on: readonly string[]): Record<string, string> =>
  (on.length > 0 ? { [MODEL_PROXY_URL_VARIABLE]: modelProxyUrl(base), [MODEL_PROXY_HARNESSES_VARIABLE]: on.join(',') } : {});

/**
 * The providers the proxy carries, each the API host it forwards to. Only the API hosts: a subscription's own service
 * (chatgpt.com, claude.ai) is never one, as the provider allows its subscription sign-in only from its own clients.
 */
export const PROXY_PROVIDERS = { anthropic: { host: 'api.anthropic.com', port: 443 }, openai: { host: 'api.openai.com', port: 443 } } as const;
export type ProxyProvider = keyof typeof PROXY_PROVIDERS;
export const isProxyProvider = (v: string): v is ProxyProvider => Object.hasOwn(PROXY_PROVIDERS, v);

/**
 * Why the proxy does not carry a request with these headers to `provider`, or undefined when it does. It carries an API key
 * only: Anthropic's `x-api-key`, OpenAI's `Bearer sk-…`. A subscription sign-in (Anthropic's OAuth bearer, a ChatGPT
 * sign-in's token) is refused: its provider allows it only from the provider's own clients, not through a proxy.
 */
export function signInProblem(provider: ProxyProvider, headers: Readonly<Record<string, string | string[] | undefined>>): string | undefined {
  const auth = String(headers.authorization ?? '');
  if (provider === 'anthropic') {
    if (headers['x-api-key']) return undefined;
    return auth ? 'the model proxy carries an Anthropic API key only (x-api-key), never a subscription sign-in' : 'the request has no Anthropic API key (x-api-key)';
  }
  if (/^Bearer\s+sk-/i.test(auth)) return undefined;
  return auth ? 'the model proxy carries an OpenAI API key only (Bearer sk-…), never a ChatGPT sign-in' : 'the request has no OpenAI API key';
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** The JSON objects of an answer: each `data:` line of a server-sent event stream, else the body as one JSON value. */
function objectsOf(body: string): Json[] {
  const parse = (t: string): Json | undefined => { try { const v: unknown = JSON.parse(t); return v && typeof v === 'object' ? v as Json : undefined; } catch { return undefined; } };
  if (!/^\s*(event|data|id|retry|:)/.test(body)) { const one = parse(body); return one ? [one] : []; }
  return body.split('\n').filter((l) => l.startsWith('data:')).flatMap((l): Json[] => { const one = parse(l.slice(5).trim()); return one ? [one] : []; });
}

/** Anthropic's Messages API: `message_start` (id, model, input and cache) and `message_delta` (output), or one message. */
function anthropicCall(objects: readonly Json[]): Omit<UsageCall, 'at' | 'durationMs'> | undefined {
  let id: string | undefined, model: string | undefined, toolCalls = 0;
  const u: Json = {};
  for (const o of objects) {
    const message = o.type === 'message_start' ? obj(o.message) : o.type === 'message' ? o : undefined;
    if (message) { id ??= ident(message.id); model ??= ident(message.model); Object.assign(u, obj(message.usage)); toolCalls += Array.isArray(message.content) ? message.content.filter((b) => obj(b).type === 'tool_use').length : 0; }
    if (o.type === 'message_delta') Object.assign(u, Object.fromEntries(Object.entries(obj(o.usage)).filter(([, v]) => v !== null && v !== undefined)));
    if (o.type === 'content_block_start' && obj(o.content_block).type === 'tool_use') toolCalls += 1;
  }
  if (!id || !model) return undefined;
  const hour = num(obj(u.cache_creation).ephemeral_1h_input_tokens);
  return {
    id, model, input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens),
    ...(hour ? { cacheWrite1h: hour } : {}), ...(toolCalls ? { toolCalls } : {}), provider: 'anthropic',
  };
}

/** OpenAI's Responses API (`response.completed`, or one response) and Chat Completions API (the chunk with `usage`, or one completion). */
function openaiCall(objects: readonly Json[]): Omit<UsageCall, 'at' | 'durationMs'> | undefined {
  let id: string | undefined, model: string | undefined, usage: Json | undefined, failed = false;
  const toolIds = new Set<string>();
  for (const o of objects) {
    const response = typeof o.type === 'string' && o.type.startsWith('response.') ? obj(o.response) : o.object === 'response' ? o : undefined;
    if (response && Object.keys(response).length > 0) {
      id = ident(response.id) ?? id; model = ident(response.model) ?? model;
      if (response.usage) usage = obj(response.usage);
      if (response.status === 'failed') failed = true;
      for (const item of Array.isArray(response.output) ? response.output : []) { const i = obj(item); if (typeof i.type === 'string' && i.type.endsWith('_call')) toolIds.add(String(i.id ?? toolIds.size)); }
      continue;
    }
    if (o.object === 'chat.completion' || o.object === 'chat.completion.chunk') {
      id ??= ident(o.id); model ??= ident(o.model);
      if (o.usage) usage = obj(o.usage);
      for (const c of Array.isArray(o.choices) ? o.choices : []) {
        const calls = [...(Array.isArray(obj(obj(c).message).tool_calls) ? obj(obj(c).message).tool_calls as unknown[] : []), ...(Array.isArray(obj(obj(c).delta).tool_calls) ? obj(obj(c).delta).tool_calls as unknown[] : [])];
        for (const t of calls) { const tid = ident(obj(t).id); if (tid) toolIds.add(tid); }
      }
    }
  }
  if (!id || !model) return undefined;
  const u = usage ?? {};
  const input = num(u.input_tokens ?? u.prompt_tokens), cached = num(obj(u.input_tokens_details ?? u.prompt_tokens_details).cached_tokens);
  const reasoning = num(obj(u.output_tokens_details ?? u.completion_tokens_details).reasoning_tokens);
  return {
    id, model, input: Math.max(0, input - cached), output: num(u.output_tokens ?? u.completion_tokens), cacheRead: cached, cacheWrite: 0,
    ...(reasoning ? { reasoning } : {}), ...(toolIds.size ? { toolCalls: toolIds.size } : {}), ...(failed ? { status: 'error' as const } : {}), provider: 'openai',
  };
}

/** What the proxy saw of one forwarded call: the provider's status and answer, its request id header, the model asked for. */
export interface ProxiedAnswer { status: number; body: string; requestId?: string; requestedModel?: string; at: string; durationMs: number }

/**
 * One provider answer as one model call: its id the provider's (the message's or the response's, else the request id
 * header), its model the one that served it (else the one asked for), its tokens and tool calls. A non-2xx answer is a
 * failed call with no tokens. Undefined: the answer names no id or no model. No text of the prompt or the answer is read.
 */
export function proxiedCall(provider: ProxyProvider, a: ProxiedAnswer): UsageCall | undefined {
  const when = { ...(isoTime(a.at) ? { at: a.at } : {}), durationMs: Math.max(0, Math.round(a.durationMs)) };
  if (a.status < 200 || a.status >= 300) {
    const id = ident(a.requestId), model = ident(a.requestedModel);
    return id && model ? { id, model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, status: 'error', provider, ...when } : undefined;
  }
  const objects = objectsOf(a.body);
  const call = provider === 'anthropic' ? anthropicCall(objects) : openaiCall(objects);
  return call ? { ...call, ...when } : undefined;
}
