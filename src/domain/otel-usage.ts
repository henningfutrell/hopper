// The usage receiver's reading (issue #3019 part 4, design.md "Usage events"): the OpenTelemetry log records a job's harness
// exports to the hopper as OTLP over HTTP with JSON (`ExportLogsServiceRequest`), turned into model calls. Claude Code's
// `claude_code.api_request` (one call, with the provider's request id, the tokens, the duration, the effort and the speed)
// and `claude_code.api_error` (a failed call, its retries the attempts before it). Codex's (part 5, codex-cli 0.173 `exec`):
// each `codex.sse_event` of kind `response.completed` (one call, with its tokens; its tool calls the `codex.tool_decision`
// records after it in the same export) and each failed `codex.api_request` (a failed call). Every other record is passed
// over, and only counts and identifiers are read: no attribute that holds text (a prompt, a response, an error, an email)
// is read. A Claude call with no request id is no call: the session log reads it, by the same id, so a call is never kept
// twice. Part 24 of issue #3023: `otlpPrompts` reads the text of Claude Code's `user_prompt` records, for the content checks
// only, and only while one is on; the text stays in memory; part 27, codex's `codex.user_prompt` records too (with
// `otel.log_user_prompt` on; with it off, codex sends `[REDACTED]`, which is no text). Codex gives no request id: a call's id is its conversation, its time and its place among the records of that time
// in the export, which is the same when the exporter sends the export again. Part 34 of issue #3023: a codex call's tool hash
// from the `codex.tool_result` records after it, each its tool's name and its arguments, hashed in memory (`toolHashOf`); the
// arguments are not kept and the output is not read. Pure.
import { toolHashOf } from './token-usage.ts';
import { ident, isoTime, type ReceiverHarness, type UsageCall } from './usage-events.ts';

/** The receiver's route, on the hopper's own URL (src/http/job-otel.ts). */
export const JOB_OTEL_LOGS_PATH = '/job/otel/v1/logs';
/** The variable that gives a job the receiver's URL, when the receiver reads its harness. */
export const OTEL_LOGS_URL_VARIABLE = 'HOPPER_OTEL_LOGS_URL';
/** The receiver's URL under a hopper URL `base`. */
export const otelLogsUrl = (base: string): string => `${base.replace(/\/+$/, '')}${JOB_OTEL_LOGS_PATH}`;

/** One model call the receiver read: the harness and session that made it, its effort and speed when the harness says. */
export interface ReceivedCall { harness: ReceiverHarness; session: string; call: UsageCall; effort?: string; speed?: string }

/** The variable that names the harnesses the receiver reads now, comma-separated: an executor exports only when it names its own. */
export const OTEL_HARNESSES_VARIABLE = 'HOPPER_OTEL_HARNESSES';

/** The variable that tells a job to export the text of its prompts (`1`): set only while a content check is on (issue #3023 part 24). */
export const OTEL_PROMPTS_VARIABLE = 'HOPPER_OTEL_PROMPTS';

/**
 * A job's receiver variables under the hopper URL `base`, while the receiver reads harnesses `on`; none while it reads none.
 * `prompts`: a content check is on, and the job exports the text of its prompts too.
 */
export const receiverVars = (base: string, on: readonly ReceiverHarness[], prompts = false): Record<string, string> =>
  (on.length > 0 ? { [OTEL_LOGS_URL_VARIABLE]: otelLogsUrl(base), [OTEL_HARNESSES_VARIABLE]: on.join(','), ...(prompts ? { [OTEL_PROMPTS_VARIABLE]: '1' } : {}) } : {});

/** The OTLP `service.name` of each harness the receiver reads: codex names its `exec` mode, the only one the hopper runs. */
const SERVICES: Readonly<Record<string, ReceiverHarness>> = { 'claude-code': 'claude-code', codex_exec: 'codex' };
const CALLS = new Set(['api_request', 'api_error']);

type Attributes = Map<string, string | number>;

/** An OTLP attribute list as a map: string, int (a string in JSON when it is an int64) and double values only. */
function attributesOf(v: unknown): Attributes {
  const out: Attributes = new Map();
  if (!Array.isArray(v)) return out;
  for (const a of v as { key?: unknown; value?: Record<string, unknown> }[]) {
    if (typeof a?.key !== 'string' || !a.value) continue;
    const { stringValue: s, intValue: i, doubleValue: d } = a.value;
    if (typeof s === 'string') out.set(a.key, s);
    else if (typeof i === 'number' || (typeof i === 'string' && /^-?\d+$/.test(i))) out.set(a.key, Number(i));
    else if (typeof d === 'number') out.set(a.key, d);
  }
  return out;
}

/** A number attribute; codex sends some counts as strings of digits. */
const numberOf = (a: Attributes, key: string): number | undefined => { const v = a.get(key); const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : undefined; };
const count = (a: Attributes, key: string): number => { const v = numberOf(a, key); return v !== undefined && v > 0 ? Math.round(v) : 0; };
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : []);

/** One Claude Code record as a call, when it is a model call with a request id and a model. */
function claudeCallOf(harness: ReceiverHarness, a: Attributes): ReceivedCall | undefined {
  const name = a.get('event.name');
  const id = ident(a.get('request_id')), model = ident(a.get('model')), session = ident(a.get('session.id'));
  if (typeof name !== 'string' || !CALLS.has(name) || !id || !model || !session) return undefined;
  const failed = name === 'api_error', at = isoTime(a.get('event.timestamp')), turn = ident(a.get('prompt.id')), effort = ident(a.get('effort')), speed = ident(a.get('speed'));
  const duration = a.get('duration_ms'), attempt = count(a, 'attempt');
  const call: UsageCall = {
    id, model, ...(at ? { at } : {}), ...(turn ? { turn } : {}),
    input: failed ? 0 : count(a, 'input_tokens'), output: failed ? 0 : count(a, 'output_tokens'), cacheRead: failed ? 0 : count(a, 'cache_read_tokens'), cacheWrite: failed ? 0 : count(a, 'cache_creation_tokens'),
    ...(!failed && count(a, 'cache_creation_1h_tokens') ? { cacheWrite1h: count(a, 'cache_creation_1h_tokens') } : {}),
    ...(typeof duration === 'number' && duration >= 0 ? { durationMs: Math.round(duration) } : {}), status: failed ? 'error' : 'ok', ...(failed && attempt > 1 ? { retries: attempt - 1 } : {}),
  };
  return { harness, session, call, ...(effort ? { effort } : {}), ...(speed ? { speed } : {}) };
}

/**
 * Codex's records as calls, in their order: a `response.completed` with its token counts is a call (its input counts the
 * cached input, which is taken out), a `tool_decision` after it is one of its tool calls, and an `api_request` its provider
 * answered with no 2xx is a failed call, its retries its attempt (counted from 0).
 */
function codexCallsOf(records: readonly Attributes[]): ReceivedCall[] {
  const out: ReceivedCall[] = [], seen = new Map<string, number>(), last = new Map<string, ReceivedCall>(), uses = new Map<ReceivedCall, string[]>();
  for (const a of records) {
    const name = a.get('event.name'), session = ident(a.get('conversation.id')), model = ident(a.get('model')), at = isoTime(a.get('event.timestamp'));
    if (!session || !model || !at) continue;
    if (name === 'codex.tool_decision') { const c = last.get(session); if (c) c.call.toolCalls = (c.call.toolCalls ?? 0) + 1; continue; }
    if (name === 'codex.tool_result') {
      const c = last.get(session), tool = a.get('tool_name'), args = a.get('arguments');
      if (c && typeof tool === 'string' && typeof args === 'string') uses.set(c, [...(uses.get(c) ?? []), `${tool}\n${args}`]);
      continue;
    }
    const status = numberOf(a, 'http.response.status_code');
    const completed = name === 'codex.sse_event' && a.get('event.kind') === 'response.completed' && a.has('input_token_count');
    const failed = name === 'codex.api_request' && !(status !== undefined && status >= 200 && status < 300);
    if (!completed && !failed) continue;
    const key = `${session}@${at}:${completed ? 'r' : 'e'}`, n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    const cached = count(a, 'cached_token_count'), reasoning = count(a, 'reasoning_token_count'), duration = numberOf(a, 'duration_ms'), attempt = count(a, 'attempt');
    const call: UsageCall = completed
      ? { id: `${key}${n}`, model, at, input: Math.max(0, count(a, 'input_token_count') - cached), output: count(a, 'output_token_count'), cacheRead: cached, cacheWrite: count(a, 'cache_write_token_count'), ...(reasoning ? { reasoning } : {}), status: 'ok' }
      : { id: `${key}${n}`, model, at, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...(duration !== undefined ? { durationMs: Math.round(duration) } : {}), status: 'error', ...(attempt ? { retries: attempt } : {}) };
    const got: ReceivedCall = { harness: 'codex', session, call };
    out.push(got);
    if (completed) last.set(session, got);
  }
  for (const [c, used] of uses) { const h = toolHashOf(used); if (h) c.call.toolHash = h; }
  return out;
}

/** The model calls in an OTLP/JSON logs export; anything that is not one is passed over. */
export function otlpUsageCalls(body: unknown): ReceivedCall[] {
  const out: ReceivedCall[] = [];
  for (const r of list((body as { resourceLogs?: unknown } | null)?.resourceLogs)) {
    const service = attributesOf((r.resource as { attributes?: unknown } | undefined)?.attributes).get('service.name');
    const harness = typeof service === 'string' ? SERVICES[service] : undefined;
    if (!harness) continue;
    const records = list(r.scopeLogs).flatMap((s) => list(s.logRecords).map((record) => attributesOf(record.attributes)));
    if (harness === 'codex') out.push(...codexCallsOf(records));
    else out.push(...records.flatMap((a) => claudeCallOf(harness, a) ?? []));
  }
  return out;
}

/** A prompt a job's harness exported with its text: for the content checks only, kept in memory, never stored. */
export interface ReceivedPrompt { harness: ReceiverHarness; session: string; text: string }

/**
 * The prompts in an OTLP/JSON logs export (issue #3023 part 24): each Claude Code `user_prompt` record that holds the text of
 * its prompt (with OTEL_LOG_USER_PROMPTS on) and a session. Every other record is passed over. Read only while a content
 * check is on.
 */
export function otlpPrompts(body: unknown): ReceivedPrompt[] {
  const out: ReceivedPrompt[] = [];
  for (const r of list((body as { resourceLogs?: unknown } | null)?.resourceLogs)) {
    const service = attributesOf((r.resource as { attributes?: unknown } | undefined)?.attributes).get('service.name');
    const harness = typeof service === 'string' ? SERVICES[service] : undefined, p = harness ? PROMPTS[harness] : undefined;
    if (!harness || !p) continue;
    for (const record of list(r.scopeLogs).flatMap((x) => list(x.logRecords))) {
      const a = attributesOf(record.attributes), text = a.get('prompt'), session = ident(a.get(p.session));
      if (a.get('event.name') === p.event && typeof text === 'string' && text.length > 0 && text !== REDACTED && session) out.push({ harness, session, text });
    }
  }
  return out;
}

/** Each harness's prompt record: its event name and the attribute that names its session. */
const PROMPTS: Readonly<Record<ReceiverHarness, { event: string; session: string } | undefined>> = {
  'claude-code': { event: 'user_prompt', session: 'session.id' }, codex: { event: 'codex.user_prompt', session: 'conversation.id' },
};
/** What codex sends in place of a prompt's text while `otel.log_user_prompt` is off. */
const REDACTED = '[REDACTED]';
