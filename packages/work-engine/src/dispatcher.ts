// The internal dispatcher (issue #3593): it takes each event the engine recorded and delivers it to every
// subscription in force that matches it, so a producer never knows who listens. It ignores an event whose
// `(source, source_event_key)` it saw before, keeps one work item's events in the order they came, and keeps a
// subscriber that throws or rejects from the others: it reports that subscriber in the dispatch result. It remembers
// at most `rememberKeys` keys and forgets the oldest first (issue #3595): a producer that keys each poll pass anew, as
// the hopper's GitHub intake does, never sends an old key again, so the set must not grow without end.
import type { DispatchContext, DispatchFailure, DispatchResult } from './contract.ts';
import type { PluginRegistry } from './registry.ts';
import type { NormalizedEvent } from './types.ts';

const ERROR_SUMMARY_MAX = 200;

/** How many `(source, source_event_key)` keys a dispatcher remembers when no limit is given. */
export const DEFAULT_REMEMBERED_KEYS = 100_000;

export interface DispatcherOptions {
  /** The most keys it remembers, and the most outbound results the engine remembers; the oldest goes first. Default DEFAULT_REMEMBERED_KEYS. */
  rememberKeys?: number;
}

/** The dispatch result of an event seen before: delivered to none. */
export const duplicateResult = (): DispatchResult => ({ delivered: 0, duplicate: true, failures: [] });

export interface Dispatcher {
  /** Marks the event's `(source, source_event_key)` seen; false when it was seen before (a duplicate). */
  admit(event: NormalizedEvent): boolean;
  /** Delivers an admitted event after the earlier events of its work item, to every matching subscriber. */
  deliver(event: NormalizedEvent, context: DispatchContext): Promise<DispatchResult>;
}

function summary(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > ERROR_SUMMARY_MAX ? `${text.slice(0, ERROR_SUMMARY_MAX - 1)}…` : text;
}

/** The key of the queue that keeps an event's order: its work item, else its source. */
function orderKey(event: NormalizedEvent): string {
  return event.work_item_id === null ? `source:${event.source}` : `item:${event.work_item_id}`;
}

export function createDispatcher(registry: PluginRegistry, options: DispatcherOptions = {}): Dispatcher {
  const limit = Math.max(1, options.rememberKeys ?? DEFAULT_REMEMBERED_KEYS);
  const seen = new Set<string>();
  const queues = new Map<string, Promise<unknown>>();

  async function deliverNow(event: NormalizedEvent, context: DispatchContext): Promise<DispatchResult> {
    const failures: DispatchFailure[] = [];
    let delivered = 0;
    // A manifest's declaration with no handler matches, but has nothing in-process to take the event.
    for (const s of registry.subscriptionsFor(event, context)) {
      if (s.handler === undefined) continue;
      try {
        await s.handler(structuredClone(event), structuredClone(context));
        delivered += 1;
      } catch (error) {
        failures.push({ plugin_id: s.plugin_id, error: summary(error) });
      }
    }
    return { delivered, duplicate: false, failures };
  }

  return {
    admit(event) {
      const idempotencyKey = JSON.stringify([event.source, event.source_event_key]);
      if (seen.has(idempotencyKey)) return false;
      seen.add(idempotencyKey);
      // A Set keeps insertion order: its first key is the oldest.
      if (seen.size > limit) seen.delete(seen.values().next().value as string);
      return true;
    },
    deliver(event, context) {
      const key = orderKey(event);
      const before = queues.get(key) ?? Promise.resolve();
      const done = before.then(() => deliverNow(event, context));
      queues.set(key, done);
      void done.finally(() => {
        if (queues.get(key) === done) queues.delete(key);
      });
      return done;
    },
  };
}
