// The usage collectors (issue #3076 part 6, design.md "Usage pull, part 6"). A usage source instance that has `collect` is a
// collector (src/domain/usage-collectors.ts). While an admin has it on (Settings → Usage pull, `collectors.on`), every
// `intervalSeconds`, on the host that holds the `usage-collectors` lease, the hopper calls its `collect` with its watermark,
// keeps the calls it answers as usage events of no job (source `collector`), and records `usage_collector.collected` with the
// new watermark, read back when a host takes the lease, so a restart or another host goes on after it. A first collect reads
// `lookbackDays` back. A collect that throws, takes too long or answers no `{ calls, watermark }` keeps the watermark, and is
// `usage_collector.failed` once, at the first failure after one that went through. The usage event settings hold for these
// events too: a harness turned off keeps none, and none is kept from before the retention. The query handlers read them as
// any other event. Counts and identifiers only.
import { soleLease, type SweepLease } from '../domain/leases.ts';
import type { Clock, UsageSource } from '../domain/ports.ts';
import type { UserStore } from '../domain/store.ts';
import { collectedEvents, collectedProblem, isCollector, type UsageCollected } from '../domain/usage-collectors.ts';
import { retentionCut, usageEventSettingsOf } from '../domain/usage-events.ts';
import { usagePullSettingsOf } from '../domain/usage-pull-settings.ts';
import { bookOfStore } from './usage-pricing.ts';

/** How often the collectors look whether one is due. */
export const USAGE_COLLECTORS_EVERY_MS = 10_000;
/** The longest one collect may take. */
export const COLLECT_TIMEOUT_MS = 60_000;
/** How many of the newest collect events a host reads for the watermarks. */
const MARKS_READ = 1000;

/** A collector as GET /api/usage/collectors lists it. */
export interface UsageCollectorView {
  name: string; on: boolean; watermark?: string; lastCollectedAt?: string; lastCalls?: number; lastKept?: number; lastFailedAt?: string; lastError?: string;
}

export interface UsageCollectorsOptions {
  store: Pick<UserStore, 'usageEvents' | 'settings' | 'events' | 'tx'>;
  clock: Clock;
  logger: { warn(line: string): void };
  /** The usage source instances now (the plugin host's). */
  sources: () => readonly UsageSource[];
  lease?: SweepLease;
  everyMs?: number;
  timeoutMs?: number;
}

export interface UsageCollectors {
  start(): void;
  stop(): Promise<void>;
  /** One look: collects each collector that is on and due (the timer does this). */
  check(): Promise<void>;
  /** Every collector, on or off, with its watermark and its last collect and failure, read from the events. */
  list(): UsageCollectorView[];
}

export function createUsageCollectors(o: UsageCollectorsOptions): UsageCollectors {
  const lease = o.lease ?? soleLease(), everyMs = o.everyMs ?? USAGE_COLLECTORS_EVERY_MS, timeoutMs = o.timeoutMs ?? COLLECT_TIMEOUT_MS;
  /** Per collector: its watermark, when it last collected (ms), whether its last collect failed, whether it has more. */
  const marks = new Map<string, string>(), lastAt = new Map<string, number>(), failing = new Set<string>(), more = new Set<string>();
  const abort = new AbortController();
  let marksRead = false, timer: ReturnType<typeof setInterval> | undefined, checking: Promise<void> | undefined;

  /** The newest watermark of each collector, and whether its newest event is a failure, from its events. */
  function readMarks(): void {
    marks.clear(); failing.clear();
    const seen = new Set<string>();
    for (const e of o.store.events.recent(MARKS_READ, ['usage_collector.collected', 'usage_collector.failed'])) {
      const name = e.data.collector, mark = e.data.watermark;
      if (typeof name !== 'string') continue;
      if (!seen.has(name) && e.type === 'usage_collector.failed') failing.add(name);
      seen.add(name);
      if (e.type === 'usage_collector.collected' && typeof mark === 'string' && !marks.has(name)) marks.set(name, mark);
    }
    marksRead = true;
  }

  function failed(name: string, error: string): void {
    if (failing.has(name)) return;
    failing.add(name);
    o.store.events.append({ type: 'usage_collector.failed', data: { collector: name, error } });
    o.logger.warn(`hopper: usage collector ${name}: ${error}`);
  }

  async function collectOne(source: UsageSource & { collect: NonNullable<UsageSource['collect']> }, lookbackDays: number): Promise<void> {
    const name = source.name, now = o.clock.now();
    const lookbackFrom = new Date(now.getTime() - lookbackDays * 86_400_000).toISOString();
    let answer: UsageCollected;
    try {
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]);
      const r: unknown = await Promise.race([
        source.collect({ since: marks.get(name), lookbackFrom, signal }),
        new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`)), { once: true }); }),
      ]);
      const problem = collectedProblem(r);
      if (problem) { failed(name, problem); return; }
      answer = r as UsageCollected;
    } catch (e) {
      failed(name, e instanceof Error ? e.message : String(e));
      return;
    }
    const recovered = failing.delete(name);
    const settings = usageEventSettingsOf(o.store.settings.getUsageEvents()), cut = retentionCut(settings, now);
    // A first collect reads no further back than its lookback, and none past the retention is kept.
    const from = marks.has(name) ? cut : (lookbackFrom > cut ? lookbackFrom : cut);
    const events = collectedEvents(name, answer.calls, now.toISOString(), bookOfStore(o.store))
      .filter((e) => !settings.off.includes(e.harness) && (e.at ?? e.readAt) >= from);
    const changed = recovered || answer.calls.length > 0 || answer.watermark !== marks.get(name);
    o.store.tx(() => {
      const kept = o.store.usageEvents.add(events);
      if (changed) o.store.events.append({ type: 'usage_collector.collected', data: { collector: name, calls: answer.calls.length, kept, watermark: answer.watermark, more: answer.more === true } });
    });
    marks.set(name, answer.watermark);
    if (answer.more === true) more.add(name); else more.delete(name);
  }

  async function checkOnce(): Promise<void> {
    const h = lease.hold();
    if (!h.held) return;
    if (h.taken || !marksRead) readMarks();
    const s = usagePullSettingsOf(o.store.settings.getUsagePull()).collectors, now = o.clock.now().getTime();
    for (const source of o.sources()) {
      if (!isCollector(source) || !s.on.includes(source.name)) { lastAt.delete(source.name); continue; }
      const was = lastAt.get(source.name);
      if (was !== undefined && !more.has(source.name) && now - was < s.intervalSeconds * 1000) continue;
      lastAt.set(source.name, now);
      await collectOne(source, s.lookbackDays);
    }
  }

  const check = (): Promise<void> => (checking ??= checkOnce().finally(() => { checking = undefined; }));

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => { void check(); }, everyMs);
      timer.unref();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      abort.abort();
      await checking;
    },
    check,
    list() {
      const on = usagePullSettingsOf(o.store.settings.getUsagePull()).collectors.on;
      const recent = o.store.events.recent(MARKS_READ, ['usage_collector.collected', 'usage_collector.failed']);
      return o.sources().filter(isCollector).map((source): UsageCollectorView => {
        const name = source.name, mine = recent.filter((e) => e.data.collector === name);
        const done = mine.find((e) => e.type === 'usage_collector.collected'), fail = mine.find((e) => e.type === 'usage_collector.failed');
        // A failure shows while it is newer than the last collect that went through.
        const failingNow = fail && (!done || fail.seq > done.seq);
        return {
          name, on: on.includes(name),
          ...(done ? { watermark: String(done.data.watermark), lastCollectedAt: done.at, lastCalls: Number(done.data.calls), lastKept: Number(done.data.kept) } : {}),
          ...(failingNow ? { lastFailedAt: fail.at, lastError: String(fail.data.error) } : {}),
        };
      });
    },
  };
}
