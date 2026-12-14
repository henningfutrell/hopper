import { randomUUID } from 'node:crypto';
import type { Clock, EventFollower, UserStore, WebhookDispatcher } from '../domain/ports.ts';
import { WEBHOOK_FAILING_AFTER, type DomainEvent, type WebhookDelivery, type WebhookSubscription } from '../domain/types.ts';
import { EVENT_EXAMPLES } from '../events/examples.ts';
import { heldWhy, type Outbound, type OutboundRequest } from '../outbound/index.ts';
import { signedHeaders } from './signer.ts';

/** The most of a receiver's answer Send test shows (issue #3346): its first characters, read no further. */
export const BODY_SNIPPET_CHARS = 500;

/** The first `max` characters of a response's body; the rest is not read. */
async function snippetOf(res: Response, max = BODY_SNIPPET_CHARS): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader(), decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length < max) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally { await reader.cancel().catch(() => {}); }
  return text.slice(0, max);
}

export interface WebhookDispatcherOptions {
  store: UserStore;
  clock: Clock;
  /**
   * The secret a delivery to the subscription is signed with, read at each one (src/webhooks/secrets.ts,
   * issue #451): a replaced or rotated secret signs from the next. Throws with why there is none.
   */
  secretOf: (sub: WebhookSubscription) => string;
  /**
   * The user's outbound sends (issue #1014, design.md "Outbound sends"): each new delivery is asked of its destination's
   * guard — a duplicate is not made, one asked while the circuit is open fails —, each POST waits for a token, and each
   * POST and held send goes into the send log.
   */
  outbound: Outbound;
  baseMs: number;
  timeoutMs?: number;
  maxAttempts?: number;
  sweepMs?: number;
}

const MAX_BACKOFF_MS = 300_000;
const IN_FLIGHT_GRACE_MS = 1000;

export function createWebhookDispatcher(o: WebhookDispatcherOptions): WebhookDispatcher {
  const { store, clock, baseMs } = o;
  const timeoutMs = o.timeoutMs ?? 5000;
  const maxAttempts = o.maxAttempts ?? 6;
  const sweepMs = o.sweepMs ?? 500;
  const listeners = new Set<(d: WebhookDelivery) => void>();
  const inFlight = new Map<string, Promise<void>>();
  let follower: EventFollower | undefined;
  /** True while the follower hands the events committed since its cursor: one may have its delivery already. */
  let catchingUp = false;
  let timer: NodeJS.Timeout | undefined;
  let running = false;

  const after = (ms: number) => new Date(clock.now().getTime() + ms).toISOString();

  function update(id: string, patch: Partial<WebhookDelivery>): WebhookDelivery {
    const d = store.webhooks.updateDelivery(id, patch);
    for (const l of [...listeners]) l(d);
    return d;
  }

  /**
   * An event that says it tells no one (`notify: false`, issue #516) is delivered to none. An event that names a
   * subscription as its `callback` (a direct query's, issue #2184) is delivered to it too, whatever events it lists. A
   * subscription's own `webhook.delivery_failing` (issue #3346) is not delivered to it: it would only fail there too.
   */
  function matches(sub: WebhookSubscription, event: DomainEvent): boolean {
    if (event.data.notify === false) return false;
    if (event.type === 'webhook.delivery_failing' && event.data.subscription === sub.name) return false;
    return sub.active && (sub.events.includes('*') || sub.events.includes(event.type) || (typeof event.data.callback === 'string' && event.data.callback === sub.name));
  }

  const request = (sub: WebhookSubscription, event: Pick<DomainEvent, 'id' | 'type' | 'jobId'>): OutboundRequest =>
    ({ sender: 'webhook', name: sub.name, url: sub.url, kind: event.type, key: `${sub.id}:${event.id}`, ...(event.jobId ? { jobId: event.jobId } : {}) });

  /** The event's deliveries, kept with the cursor in one transaction (issue #1572): made once, or again at the next start. */
  function enqueue(event: DomainEvent): void {
    store.tx(() => {
      for (const sub of store.webhooks.list()) {
        if (!matches(sub, event)) continue;
        if (catchingUp && store.webhooks.hasDelivery(sub.id, event.seq)) continue;
        const asked = o.outbound.ask(request(sub, event));
        if (asked === 'duplicate') continue;
        const d = store.webhooks.createDelivery(sub.id, event);
        if (asked === 'circuit-open') update(d.id, { status: 'failed', lastError: heldWhy(asked), nextAttemptAt: undefined });
        else for (const l of [...listeners]) l(d);
      }
      follower?.save(event.seq);
    });
    // Listeners must not re-enter synchronously (ports.ts): defer the sweep.
    setImmediate(sweep);
  }

  /**
   * One POST of `event` to the subscription, signed in its signing mode (issue #3346): the receiver's status, and the error
   * when it is not a 2xx; with `snippet` (Send test), the first characters of its answer too.
   */
  async function send(sub: WebhookSubscription, event: { type: string }, deliveryId: string, snippet = false): Promise<{ statusCode?: number; error?: string; body?: string }> {
    const body = JSON.stringify(event);
    const timestamp = String(Math.floor(clock.now().getTime() / 1000));
    try {
      const signed = signedHeaders(sub.signing, o.secretOf(sub), { id: deliveryId, timestamp, body });
      const res = await fetch(sub.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hopper-event': event.type, 'x-hopper-delivery': deliveryId, 'x-hopper-timestamp': timestamp, ...signed },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = snippet ? await snippetOf(res) : (await res.body?.cancel(), undefined);
      return { statusCode: res.status, ...(res.ok ? {} : { error: `HTTP ${res.status}` }), ...(text ? { body: text } : {}) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Keeps the attempt in the subscription's health (issue #3346): at the WEBHOOK_FAILING_AFTER-th failure in a row it is
   * failing, `webhook.delivery_failing`, once; the first that goes through after, `webhook.delivery_recovered`.
   */
  function keepHealth(sub: WebhookSubscription, statusCode: number | undefined, error: string | undefined): void {
    const h = store.webhooks.attempted(sub.id, error === undefined ? { ok: true } : { ok: false, ...(statusCode !== undefined ? { statusCode } : {}), error });
    if (!h) return;
    if (error !== undefined && h.failures === WEBHOOK_FAILING_AFTER) {
      store.events.append({ type: 'webhook.delivery_failing', data: { subscription: sub.name, failures: h.failures, ...(statusCode !== undefined ? { statusCode } : {}), error } });
    } else if (error === undefined && h.before >= WEBHOOK_FAILING_AFTER) {
      store.events.append({ type: 'webhook.delivery_recovered', data: { subscription: sub.name, failures: h.before } });
    }
  }

  async function post(d: WebhookDelivery, sub: WebhookSubscription, event: DomainEvent, r: OutboundRequest): Promise<void> {
    const { statusCode, error } = await send(sub, event, d.id);
    o.outbound.posted(r, { ...(statusCode !== undefined ? { status: statusCode } : {}), ...(error !== undefined ? { error } : {}) });
    keepHealth(sub, statusCode, error);
    const attempts = d.attempts + 1;
    if (error === undefined) {
      update(d.id, { status: 'delivered', attempts, lastStatusCode: statusCode, lastError: undefined, nextAttemptAt: undefined });
    } else if (attempts >= maxAttempts) {
      update(d.id, { status: 'failed', attempts, lastStatusCode: statusCode, lastError: error, nextAttemptAt: undefined });
    } else {
      const backoff = Math.min(baseMs * 2 ** (attempts - 1), MAX_BACKOFF_MS);
      update(d.id, { status: 'retrying', attempts, lastStatusCode: statusCode, lastError: error, nextAttemptAt: after(backoff) });
    }
  }

  /**
   * One attempt of a due delivery. Claimed first (issue #1627): on two hosts on one database, the host whose claim went
   * through posts it, and the other leaves it.
   */
  async function attempt(due: WebhookDelivery): Promise<void> {
    const d = store.webhooks.claimDelivery(due.id, clock.now(), after(timeoutMs + IN_FLIGHT_GRACE_MS));
    if (!d) return;
    for (const l of [...listeners]) l(d);
    const sub = store.webhooks.get(d.subscriptionId);
    if (!sub) return; // deleted: the store already failed its deliveries
    if (!sub.active) {
      update(d.id, { status: 'failed', lastError: 'subscription inactive', nextAttemptAt: undefined });
      return;
    }
    const event = store.events.since(d.eventSeq - 1, 1)[0];
    if (!event || event.seq !== d.eventSeq) {
      update(d.id, { status: 'failed', lastError: 'event not found', nextAttemptAt: undefined });
      return;
    }
    const r = request(sub, event);
    if (o.outbound.isOpen(r)) {
      o.outbound.held(r, 'circuit-open');
      update(d.id, { status: 'failed', lastError: heldWhy('circuit-open'), nextAttemptAt: undefined });
      return;
    }
    // No token: the delivery is due again, and a later sweep sends it; no attempt is spent.
    if (o.outbound.take(r) > 0) { update(d.id, { nextAttemptAt: due.nextAttemptAt }); return; }
    await post(d, sub, event, r);
  }

  function sweep(): void {
    if (!running) return;
    for (const d of store.webhooks.dueDeliveries(clock.now())) {
      if (inFlight.has(d.id)) continue;
      const p = attempt(d)
        .catch((e) => console.error('webhook delivery error', d.id, e))
        .finally(() => inFlight.delete(d.id));
      inFlight.set(d.id, p);
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      catchingUp = true;
      try { follower = store.eventCursors.follow('webhooks', enqueue); } finally { catchingUp = false; }
      follower.save();
      timer = setInterval(sweep, sweepMs);
      timer.unref();
      sweep();
    },
    async stop() {
      running = false;
      follower?.stop();
      follower = undefined;
      if (timer) clearInterval(timer);
      timer = undefined;
      await Promise.all(inFlight.values());
    },
    onDeliveryUpdated(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async test(name) {
      const sub = store.webhooks.list().find((s) => s.name === name);
      if (!sub) return undefined;
      try { o.secretOf(sub); } catch (e) { return { ok: false, detail: (e as Error).message }; }
      // Shaped like a delivered event, so a receiver's parser takes it; never appended to the event log.
      // Issue #481: typed as the first event type the subscription names, with that type's example data,
      // so the receiver's routing matches real events; `webhook.test` for `*` only.
      const at = clock.now().toISOString();
      const id = `test-${randomUUID()}`;
      const type = sub.events.find((t) => t !== '*') ?? 'webhook.test';
      const example = (EVENT_EXAMPLES as Record<string, Record<string, unknown> | undefined>)[type] ?? {};
      const event = { seq: 0, schemaVersion: 1, id, type, at, data: { ...example, test: true, subscription: sub.name } };
      // A person's test passes the guard too, with no dedupe key: a press is never a duplicate.
      // Issue #3346: the receiver's answer, its first characters, so a person sees why it refused. Health is not changed.
      let answer: string | undefined;
      const r = await o.outbound.send({ sender: 'webhook', name: sub.name, url: sub.url, kind: type }, async () => {
        const res = await send(sub, event, id, true);
        answer = res.body;
        return { ...(res.statusCode !== undefined ? { status: res.statusCode } : {}), ...(res.error !== undefined ? { error: res.error } : {}) };
      });
      return { ok: r.error === undefined, ...(r.status !== undefined ? { status: r.status } : {}), detail: r.error ?? `HTTP ${r.status}`, ...(answer !== undefined ? { body: answer } : {}) };
    },
  };
}
