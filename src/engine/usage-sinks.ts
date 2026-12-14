// The usage sinks' sends (issue #3076 part 3, design.md "Usage pull, part 3"). Every `everyMs`, on the host that holds its
// lease, each sink that is on and due — its due time came since its last send, or a pull sink's last page was full — and not
// in its quiet hours reads its query (./usage-pull.ts, as the API answers it) and POSTs the answer to its webhook
// subscription's URL, signed with that subscription's secret as a webhook delivery is, through the user's outbound sends
// (rate limit, circuit, send log). A pull sink sends only the events kept after its watermark, and an empty page not at all.
// A send recorded `usage_sink.sent` (with a pull sink's new watermark); a send that failed is tried again after
// `sinkRetryMs`, at most the sink's `retries` times, then recorded `usage_sink.failed`, and the sink waits for its next due
// time. Each sink's last due time and watermark are read from those events when this host takes the lease, so a restart or
// another host goes on where the last send stopped. Send now sends one at once, whatever its due time and quiet hours.
// Issue #3022 part 12: a financials sink sends the financials (./financials.ts, as the API answers them) as they stood at
// its due time, the scheduled summary; a monthly sink is due at 00:00 UTC on the first of each month.
import { randomUUID } from 'node:crypto';
import { soleLease, type SweepLease } from '../domain/leases.ts';
import type { Clock } from '../domain/ports.ts';
import type { UserStore } from '../domain/store.ts';
import type { WebhookSubscription } from '../domain/types.ts';
import { usagePullQuery, usageStatsQuery } from '../domain/usage-pull-query.ts';
import { usagePullSettingsOf } from '../domain/usage-pull-settings.ts';
import { sinkAsAt, sinkDueOf, sinkQueryValues, sinkQuiet, sinkRetryMs, usageSinkSettingsOf, type UsageSink } from '../domain/usage-sinks.ts';
import { financialCsv } from '../domain/financials.ts';
import { financialsQuery } from '../domain/financials-query.ts';
import type { UsageSourceReport } from '../domain/usage.ts';
import { EngineError } from './errors.ts';
import { financialsOf } from './financials.ts';
import type { Outbound } from '../outbound/index.ts';
import { signedHeaders } from '../webhooks/signer.ts';
import { usagePullAnswer, usageStatsAnswer, type UsageAnswer } from './usage-pull.ts';

/** How often the sinks are looked at. */
export const USAGE_SINKS_EVERY_MS = 30_000;
/** The events read back at a lease's take: enough for each sink's last send. */
const MARKS_READ = 500;
const SEND_TIMEOUT_MS = 15_000;

export interface UsageSinksOptions {
  store: UserStore;
  clock: Clock;
  logger: { warn(line: string): void };
  outbound: Outbound;
  /** The signing secret of a webhook subscription; throws with why there is none. */
  secretOf: (sub: WebhookSubscription) => string;
  /** Whose usage it is, for the jobs' attribution (as a request's `ownerOf`). */
  owner: () => string | undefined;
  /** The user's usage sources and their states, for the financials' account day budgets; none unless given. */
  sources?: () => readonly UsageSourceReport[];
  lease?: SweepLease;
  everyMs?: number;
  timeoutMs?: number;
}

/** What one send did: sent with the receiver's status and how many rows or events, nothing to send, or failed and why. */
export type UsageSinkResult = { ok: true; status?: number; rows: number; watermark?: string } | { ok: true; empty: true } | { ok: false; error: string; status?: number };

export interface UsageSinks {
  start(): void;
  stop(): Promise<void>;
  /** Looks at every sink once (the timer does this). */
  check(): Promise<void>;
  /** Sends the sink now; undefined: no sink of that name. */
  sendNow(name: string, by: string): Promise<UsageSinkResult | undefined>;
}

interface Mark { due?: string; watermark?: string; more?: boolean; attempts: number; retryAt?: number }

export function createUsageSinks(o: UsageSinksOptions): UsageSinks {
  const lease = o.lease ?? soleLease(), everyMs = o.everyMs ?? USAGE_SINKS_EVERY_MS, timeoutMs = o.timeoutMs ?? SEND_TIMEOUT_MS;
  let marks = new Map<string, Mark>();
  let timer: ReturnType<typeof setInterval> | undefined, checking: Promise<void> | undefined;
  const sending = new Set<string>();

  /** Each sink's last due time and watermark, from its newest sent or failed event; the tries of a send under way kept. */
  function readMarks(): void {
    const next = new Map<string, Mark>([...marks].map(([name, m]) => [name, { attempts: m.attempts, ...(m.retryAt !== undefined ? { retryAt: m.retryAt } : {}) }]));
    for (const e of o.store.events.recent(MARKS_READ, ['usage_sink.sent', 'usage_sink.failed'])) {
      const name = e.data.sink as string;
      const m = next.get(name) ?? { attempts: 0 };
      if (e.type === 'usage_sink.failed' && typeof e.data.by === 'string') { next.set(name, m); continue; }
      if (m.due === undefined && typeof e.data.due === 'string') m.due = e.data.due;
      if (m.watermark === undefined && typeof e.data.watermark === 'string') { m.watermark = e.data.watermark; m.more = e.data.more === true; }
      next.set(name, m);
    }
    marks = next;
  }

  const markOf = (name: string): Mark => { const m = marks.get(name) ?? { attempts: 0 }; marks.set(name, m); return m; };

  /** The financials as at `due`'s instant before, as JSON or CSV (part 12). */
  function financialsAnswer(s: UsageSink, due: string): UsageAnswer<unknown> {
    const q = financialsQuery.parse({ ...sinkQueryValues(s.query), format: s.format });
    const view = financialsOf(o.store, q, sinkAsAt(due), o.owner(), o.sources?.() ?? []);
    if (!view) throw new EngineError('invalid', 'to is before from');
    const csv = q.format === 'csv';
    return { format: q.format, view, text: csv ? financialCsv(view.rows) : JSON.stringify(view), contentType: csv ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8', headers: {} };
  }

  function answerOf(s: UsageSink, m: Mark, due: string): UsageAnswer<unknown> {
    if (s.read === 'financials') return financialsAnswer(s, due);
    const values = { ...sinkQueryValues(s.query), format: s.format }, settings = usagePullSettingsOf(o.store.settings.getUsagePull());
    if (s.read === 'stats') return usageStatsAnswer(o.store, o.owner(), usageStatsQuery.parse(values), o.clock.now(), settings);
    return usagePullAnswer(o.store, o.owner(), usagePullQuery.parse({ ...values, after: m.watermark ?? '0' }), settings);
  }

  async function post(s: UsageSink, sub: WebhookSubscription, a: UsageAnswer<unknown>, due: string): Promise<{ status?: number; error?: string }> {
    const timestamp = String(Math.floor(o.clock.now().getTime() / 1000)), delivery = randomUUID();
    let signed: Record<string, string>; // in the subscription's signing mode (issue #3346)
    try { signed = signedHeaders(sub.signing, o.secretOf(sub), { id: delivery, timestamp, body: a.text }); } catch (e) { return { error: (e as Error).message }; }
    return o.outbound.send({ sender: 'webhook', name: sub.name, url: sub.url, kind: 'usage_sink.export' }, async () => {
      try {
        const res = await fetch(sub.url, {
          method: 'POST', body: a.text, signal: AbortSignal.timeout(timeoutMs),
          headers: { ...a.headers, 'content-type': a.contentType, 'x-hopper-event': 'usage_sink.export', 'x-hopper-delivery': delivery, 'x-hopper-timestamp': timestamp, ...signed, 'x-hopper-sink': s.name, 'x-hopper-due': due },
        });
        await res.body?.cancel();
        return res.ok ? { status: res.status } : { status: res.status, error: `HTTP ${res.status}` };
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    });
  }

  /** One send of the sink for `due`: recorded when it went through, or when it failed and no try is left. */
  async function send(s: UsageSink, due: string, retries: number, by?: string): Promise<UsageSinkResult> {
    const m = markOf(s.name), base = { sink: s.name, webhook: s.webhook, read: s.read, format: s.format, due, ...(by ? { by } : {}) };
    const fail = (error: string, status?: number): UsageSinkResult => {
      if (by) {
        o.store.events.append({ type: 'usage_sink.failed', data: { ...base, attempts: 1, error, ...(status !== undefined ? { status } : {}) } });
        return { ok: false, error, ...(status !== undefined ? { status } : {}) };
      }
      m.attempts += 1;
      if (m.attempts <= retries) { m.retryAt = o.clock.now().getTime() + sinkRetryMs(m.attempts); return { ok: false, error, ...(status !== undefined ? { status } : {}) }; }
      o.store.events.append({ type: 'usage_sink.failed', data: { ...base, attempts: m.attempts, error, ...(status !== undefined ? { status } : {}) } });
      Object.assign(m, { due, attempts: 0, retryAt: undefined });
      return { ok: false, error, ...(status !== undefined ? { status } : {}) };
    };
    const sub = o.store.webhooks.list().find((w) => w.name === s.webhook);
    if (!sub) return fail(`no webhook subscription is named ${s.webhook}`);
    if (!sub.active) return fail(`the webhook subscription ${s.webhook} is not active`);
    let a: UsageAnswer<unknown>;
    try { a = answerOf(s, m, due); } catch (e) { return fail((e as Error).message); }
    const pulled = s.read === 'pull' ? a.view as { events: unknown[]; watermark: string; more: boolean } : undefined;
    if (pulled && pulled.events.length === 0) { Object.assign(m, { due, more: false, attempts: 0, retryAt: undefined }); return { ok: true, empty: true }; }
    const r = await post(s, sub, a, due);
    if (r.error !== undefined) return fail(r.error, r.status);
    const rows = pulled ? pulled.events.length : (a.view as { rows: unknown[] }).rows.length;
    o.store.events.append({ type: 'usage_sink.sent', data: { ...base, rows, ...(r.status !== undefined ? { status: r.status } : {}), ...(pulled ? { watermark: pulled.watermark, more: pulled.more } : {}) } });
    Object.assign(m, { due, attempts: 0, retryAt: undefined, ...(pulled ? { watermark: pulled.watermark, more: pulled.more } : {}) });
    return { ok: true, rows, ...(r.status !== undefined ? { status: r.status } : {}), ...(pulled ? { watermark: pulled.watermark } : {}) };
  }

  /** Whether the sink sends now, and for which due time. */
  function dueNow(s: UsageSink, now: Date): string | undefined {
    if (!s.on || sinkQuiet(s, now)) return undefined;
    const m = markOf(s.name), due = sinkDueOf(s, now);
    if (m.retryAt !== undefined) return now.getTime() >= m.retryAt ? due : undefined;
    if (m.due === undefined || m.due < due) return due;
    return s.read === 'pull' && m.more ? due : undefined;
  }

  async function checkOnce(): Promise<void> {
    const h = lease.hold();
    if (!h.held) return;
    if (h.taken) readMarks();
    const now = o.clock.now(), sinks = usageSinkSettingsOf(o.store.settings.getUsageSinks()).sinks;
    if (!sinks.some((s) => dueNow(s, now) !== undefined)) return;
    readMarks(); // a Send now on another host moved a mark
    for (const s of sinks) {
      const due = dueNow(s, now);
      if (due === undefined || sending.has(s.name)) continue;
      sending.add(s.name);
      try { await send(s, due, s.retries); } catch (e) { o.logger.warn(`hopper: usage sink ${s.name}: ${(e as Error).message}`); } finally { sending.delete(s.name); }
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
    async sendNow(name, by) {
      const s = usageSinkSettingsOf(o.store.settings.getUsageSinks()).sinks.find((x) => x.name === name);
      if (!s) return undefined;
      if (sending.has(name)) return { ok: false, error: `a send of ${name} is under way` };
      readMarks();
      sending.add(name);
      try { return await send(s, sinkDueOf(s, o.clock.now()), 0, by); } finally { sending.delete(name); }
    },
  };
}
