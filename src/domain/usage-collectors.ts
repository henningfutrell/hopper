// Usage collectors (issue #3076 part 6, design.md "Usage pull, part 6"): the inbound side of the usage pull. A collector is a
// usage source plugin instance that also has `collect`: it reads usage or billing data the user already granted (an export, a
// usage API, a file) since a watermark of its own, and answers the model calls it found and its new watermark. The hopper
// keeps each call as a usage event of no job (`job_id` empty), its session `collector:<instance>`, its source `collector`,
// so the usage stats, the usage pull, the usage metrics and every sink read it with no change to their handlers. A
// collector never calls a model. Counts and identifiers only: `usageEvent` drops every name that is no identifier. Pure.
import type { Pricing } from './price-book.ts';
import { isHarness, usageEvent, type UsageCall, type UsageEvent } from './usage-events.ts';

/**
 * One model call as a collector read it: a usage call, and where it can say so, the harness, the provider, the model the
 * caller asked for, the machine and the account. `harness` absent or no harness name: `collector`.
 */
export interface CollectedCall extends UsageCall { harness?: string; requestedModel?: string; machineId?: string; account?: string }

/**
 * What one `collect` answers: the calls after the watermark it was given, and its new watermark — any string of its own (a
 * time, a cursor, an id), given back at its next `collect`. `more`: it has more calls now; the hopper collects again soon.
 */
export interface UsageCollected { calls: CollectedCall[]; watermark: string; more?: boolean }

/**
 * The collector seam: what a usage source instance adds to be a collector. `since`: the watermark of its last `collect` that
 * the hopper kept, or undefined at the first; then `lookbackFrom` says how far back to read. Throws on a failed read.
 */
export interface UsageCollector {
  collect(o: { since: string | undefined; lookbackFrom: string; signal: AbortSignal }): Promise<UsageCollected>;
}

/** The harness a collected call names when it names none. */
export const COLLECTOR_HARNESS = 'collector';
/** The session of a collector's events: one per collector instance. */
export const collectorSession = (instance: string): string => `collector:${instance}`;
/** The most calls one `collect` may answer; the rest are dropped and the collector is told so in the log. */
export const COLLECTED_MAX = 10_000;
/** The longest watermark kept. */
export const COLLECTOR_WATERMARK_MAX = 500;

/** Whether `x` is a collector: a usage source instance with `collect`. */
export const isCollector = <T extends object>(x: T): x is T & UsageCollector => typeof (x as Partial<UsageCollector>).collect === 'function';

/**
 * Why an answer of `collect` is not one, or undefined when it is: an object with `calls` (an array of at most
 * `COLLECTED_MAX`) and a non-empty `watermark` of at most `COLLECTOR_WATERMARK_MAX` characters.
 */
export function collectedProblem(x: unknown): string | undefined {
  if (typeof x !== 'object' || x === null) return 'collect must answer an object { calls, watermark }';
  const a = x as Record<string, unknown>;
  if (!Array.isArray(a.calls)) return 'collect must answer calls, an array';
  if (a.calls.length > COLLECTED_MAX) return `collect answered ${a.calls.length} calls, more than ${COLLECTED_MAX}`;
  if (typeof a.watermark !== 'string' || a.watermark === '' || a.watermark.length > COLLECTOR_WATERMARK_MAX) return `collect must answer a watermark, a string of 1 to ${COLLECTOR_WATERMARK_MAX} characters`;
  return undefined;
}

const count = (v: unknown): number | undefined => (Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : undefined);

/**
 * The calls of collector `instance` as usage events, priced by the user's price book. A call with no id or model that is an
 * identifier, or a token count that is no whole number from 0, is dropped.
 */
export function collectedEvents(instance: string, calls: readonly CollectedCall[], readAt: string, pricing?: Pricing): UsageEvent[] {
  return calls.flatMap((c) => {
    if (typeof c !== 'object' || c === null) return [];
    const [input, output, cacheRead, cacheWrite] = [c.input, c.output, c.cacheRead, c.cacheWrite].map(count);
    if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined) return [];
    // Only the fields an event keeps, each checked: a plugin's call is not trusted to be well typed.
    const n = (k: string, v: unknown): Record<string, number> => (count(v) !== undefined ? { [k]: count(v)! } : {});
    const s = (k: string, v: unknown): Record<string, string> => (typeof v === 'string' ? { [k]: v } : {});
    const call: UsageCall = {
      id: String(c.id), model: String(c.model), input, output, cacheRead, cacheWrite,
      ...n('cacheWrite1h', c.cacheWrite1h), ...n('reasoning', c.reasoning), ...n('durationMs', c.durationMs), ...n('retries', c.retries), ...n('toolCalls', c.toolCalls),
      ...s('at', c.at), ...s('provider', c.provider), ...s('turn', c.turn), ...s('speed', c.speed), ...s('serviceTier', c.serviceTier),
      ...(c.status === 'ok' || c.status === 'error' ? { status: c.status } : {}),
    };
    const harness = isHarness(c.harness) ? c.harness : COLLECTOR_HARNESS;
    const e = usageEvent(call, {
      jobId: '', session: collectorSession(instance), harness, source: 'collector', readAt,
      ...s('requestedModel', c.requestedModel), ...s('machineId', c.machineId), ...s('account', c.account),
    }, pricing);
    return e ? [e] : [];
  });
}
