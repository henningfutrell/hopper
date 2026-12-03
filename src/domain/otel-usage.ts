// The usage receiver's reading (issue #3019 part 4, design.md "Usage events"): the OpenTelemetry log records a job's harness
// exports to the hopper as OTLP over HTTP with JSON (`ExportLogsServiceRequest`), turned into model calls. Claude Code's
// `claude_code.api_request` (one call, with the provider's request id, the tokens, the duration, the effort and the speed)
// and `claude_code.api_error` (a failed call, its retries the attempts before it). Every other record is passed over, and
// only counts and identifiers are read: no attribute that holds text (a prompt, a response, an error) is read. A call with
// no request id is no call: the session log reads it, by the same id, so a call is never kept twice. Pure.
import { ident, isoTime, type ReceiverHarness, type UsageCall } from './usage-events.ts';

/** The receiver's route, on the hopper's own URL (src/http/job-otel.ts). */
export const JOB_OTEL_LOGS_PATH = '/job/otel/v1/logs';
/** The variable that gives a job the receiver's URL, when the receiver reads its harness. */
export const OTEL_LOGS_URL_VARIABLE = 'HOPPER_OTEL_LOGS_URL';
/** The receiver's URL under a hopper URL `base`. */
export const otelLogsUrl = (base: string): string => `${base.replace(/\/+$/, '')}${JOB_OTEL_LOGS_PATH}`;

/** One model call the receiver read: the harness and session that made it, its effort and speed when the harness says. */
export interface ReceivedCall { harness: ReceiverHarness; session: string; call: UsageCall; effort?: string; speed?: string }

/** The OTLP `service.name` of each harness the receiver reads. */
const SERVICES: Readonly<Record<string, ReceiverHarness>> = { 'claude-code': 'claude-code' };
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

const count = (a: Attributes, key: string): number => { const v = a.get(key); return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0; };
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : []);

/** One record as a call, when it is a model call of a known harness with a request id and a model. */
function callOf(harness: ReceiverHarness, a: Attributes): ReceivedCall | undefined {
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

/** The model calls in an OTLP/JSON logs export; anything that is not one is passed over. */
export function otlpUsageCalls(body: unknown): ReceivedCall[] {
  const out: ReceivedCall[] = [];
  for (const r of list((body as { resourceLogs?: unknown } | null)?.resourceLogs)) {
    const service = attributesOf((r.resource as { attributes?: unknown } | undefined)?.attributes).get('service.name');
    const harness = typeof service === 'string' ? SERVICES[service] : undefined;
    if (!harness) continue;
    for (const s of list(r.scopeLogs)) {
      for (const record of list(s.logRecords)) {
        const got = callOf(harness, attributesOf(record.attributes));
        if (got) out.push(got);
      }
    }
  }
  return out;
}
