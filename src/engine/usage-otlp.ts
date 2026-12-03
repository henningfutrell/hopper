// The usage OTLP export (issue #3076 part 5, design.md "Usage pull, part 5"). While an admin has it on (Settings → Usage pull,
// `otlp`), every `intervalSeconds`, on the host that holds its lease: the usage stats of the usage metrics' range go to
// `<url>/v1/metrics` as OTLP gauges (the same numbers `GET /api/usage/metrics` answers), and the usage events kept after its
// watermark go to `<url>/v1/logs` as OTLP log records, at most `batchSize` a request and a few requests a look. OTLP over
// HTTP and JSON (./usage-otlp-payload.ts), through the user's outbound sends (rate limit, circuit, send log). A logs request
// that went through is `usage_otlp.exported` with its new watermark, read back when this host takes the lease, so a restart or
// another host goes on after the last events sent; one that failed keeps the watermark, so the next look sends them again.
// The first failure of a signal after it worked is `usage_otlp.failed`, once; a metrics export that went through records
// nothing but its send log row. No credential goes with a request. Counts and identifiers only.
import { soleLease, type SweepLease } from '../domain/leases.ts';
import type { Clock } from '../domain/ports.ts';
import type { UserStore } from '../domain/store.ts';
import { USAGE_METRIC_LABELS } from '../domain/usage-metrics.ts';
import { usagePullQuery } from '../domain/usage-pull-query.ts';
import { usagePullSettingsOf, type UsageOtlpSignal, type UsagePullSettings } from '../domain/usage-pull-settings.ts';
import { USAGE_METRICS, usageRangeOf } from '../domain/usage-stats.ts';
import type { Outbound, PostResult } from '../outbound/index.ts';
import { usagePullAnswer, statsRowsOf } from './usage-pull.ts';
import { usageOtlpLogs, usageOtlpMetrics, usageOtlpResource } from './usage-otlp-payload.ts';

/** How often the export looks whether it is due. */
export const USAGE_OTLP_EVERY_MS = 10_000;
/** The most logs requests one look sends; the rest go at the next look. */
export const USAGE_OTLP_MOST_BATCHES = 10;
const SEND_TIMEOUT_MS = 15_000;
const MARKS_READ = 200;

export interface UsageOtlpOptions {
  store: Pick<UserStore, 'jobs' | 'usageEvents' | 'settings' | 'dailyUsage' | 'events'>;
  clock: Clock;
  logger: { warn(line: string): void };
  outbound: Outbound;
  /** Whose usage it is, for the jobs' attribution (as a request's `ownerOf`). */
  owner: () => string | undefined;
  lease?: SweepLease;
  everyMs?: number;
  timeoutMs?: number;
}

export interface UsageOtlp {
  start(): void;
  stop(): Promise<void>;
  /** One look: exports when it is on and due (the timer does this). */
  check(): Promise<void>;
}

export function createUsageOtlp(o: UsageOtlpOptions): UsageOtlp {
  const lease = o.lease ?? soleLease(), everyMs = o.everyMs ?? USAGE_OTLP_EVERY_MS, timeoutMs = o.timeoutMs ?? SEND_TIMEOUT_MS;
  const resource = usageOtlpResource(), failing = new Set<UsageOtlpSignal>();
  let watermark: string | undefined, lastAt: number | undefined, marksRead = false;
  let timer: ReturnType<typeof setInterval> | undefined, checking: Promise<void> | undefined;

  /** The watermark of the last logs request that went through, from its event. */
  function readWatermark(): void {
    const last = o.store.events.recent(MARKS_READ, ['usage_otlp.exported']).find((e) => typeof e.data.watermark === 'string');
    watermark = last?.data.watermark as string | undefined;
    marksRead = true;
  }

  function post(signal: UsageOtlpSignal, base: string, body: string): Promise<PostResult> {
    const url = `${base}/v1/${signal}`;
    return o.outbound.send({ sender: 'usage-otlp', name: 'usage-otlp', url, kind: signal }, async () => {
      try {
        const res = await fetch(url, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers: { 'content-type': 'application/json' } });
        await res.body?.cancel();
        return res.ok ? { status: res.status } : { status: res.status, error: `HTTP ${res.status}` };
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    });
  }

  /** Whether the request went through; a failure is recorded once, at the first after one that worked. */
  function outcome(signal: UsageOtlpSignal, r: PostResult): boolean {
    if (r.error === undefined) { failing.delete(signal); return true; }
    if (!failing.has(signal)) {
      failing.add(signal);
      o.store.events.append({ type: 'usage_otlp.failed', data: { signal, error: r.error, ...(r.status !== undefined ? { status: r.status } : {}) } });
      o.logger.warn(`hopper: usage OTLP export of ${signal}: ${r.error}`);
    }
    return false;
  }

  async function exportMetrics(s: UsagePullSettings, now: Date): Promise<void> {
    const range = usageRangeOf({ range: s.metrics.range }, now, s.metrics.range);
    const rows = statsRowsOf({ store: o.store }, o.owner(), { ...range, grain: 'range', groupBy: [...USAGE_METRIC_LABELS], metrics: [...USAGE_METRICS], filters: {} });
    const body = await usageOtlpMetrics(rows, (Date.parse(range.to) - Date.parse(range.from)) / 1000, resource);
    outcome('metrics', await post('metrics', s.otlp.url, body));
  }

  async function exportLogs(s: UsagePullSettings): Promise<void> {
    const settings = { ...s, pageMax: Math.max(s.pageMax, s.otlp.batchSize) };
    for (let i = 0; i < USAGE_OTLP_MOST_BATCHES; i++) {
      const view = usagePullAnswer(o.store, o.owner(), usagePullQuery.parse({ after: watermark ?? '0', limit: String(s.otlp.batchSize), format: 'json' }), settings).view;
      if (view.events.length === 0) return;
      const r = await post('logs', s.otlp.url, await usageOtlpLogs(view.events, resource));
      if (!outcome('logs', r)) return;
      o.store.events.append({ type: 'usage_otlp.exported', data: { signal: 'logs', events: view.events.length, watermark: view.watermark, more: view.more, ...(r.status !== undefined ? { status: r.status } : {}) } });
      watermark = view.watermark;
      if (!view.more) return;
    }
  }

  async function checkOnce(): Promise<void> {
    const h = lease.hold();
    if (!h.held) return;
    if (h.taken || !marksRead) readWatermark();
    const s = usagePullSettingsOf(o.store.settings.getUsagePull()), now = o.clock.now();
    if (!s.otlp.on) { lastAt = undefined; return; }
    if (lastAt !== undefined && now.getTime() - lastAt < s.otlp.intervalSeconds * 1000) return;
    lastAt = now.getTime();
    for (const [signal, run] of [['metrics', () => exportMetrics(s, now)], ['logs', () => exportLogs(s)]] as const) {
      if (!s.otlp.signals.includes(signal)) continue;
      try { await run(); } catch (e) { outcome(signal, { error: (e as Error).message }); }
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
      await checking;
    },
    check,
  };
}
