// Engine webhooks (issue #3594): the engine's signed outbound POSTs of work state changes to the endpoints the
// central integration config lists. Each endpoint is a subscriber of the internal dispatcher: its handler queues the
// delivery and returns, so an endpoint that is slow or down holds up no other subscriber. One endpoint's deliveries go
// in order; each is tried at most its retry policy's attempts, with an exponential backoff, on a network error, a
// timeout, 408, 429 or 5xx. The signing secret is read at each delivery and is never in an outcome, an error or a log.
import type { DispatchContext, EventHandler } from './contract.ts';
import type { SecretResolver, WebhookIntegration } from './integration-config.ts';
import type { NormalizedEvent, WorkItem } from './types.ts';
import { DELIVERY_HEADER, deliveryId, EVENT_HEADER, isWorkStateEvent, signature, SIGNATURE_HEADER } from './webhook-signing.ts';

/** What became of one delivery: after how many attempts, and the last status or error. No secret, no body. */
export interface DeliveryOutcome {
  target_id: string;
  delivery_id: string;
  event_type: string;
  ok: boolean;
  attempts: number;
  status: number | null;
  error: string | null;
}

export interface WebhookEmitterOptions {
  resolveSecret: SecretResolver;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onOutcome?: (outcome: DeliveryOutcome) => void;
}

export interface WebhookEmitter {
  /** The dispatcher handler of one endpoint. */
  handlerFor(target: WebhookIntegration): EventHandler;
  /** Resolves once every queued delivery ended. */
  idle(): Promise<void>;
}

/** What an engine webhook's body carries of a work item: all but its private tags, which never leave the engine. */
export type PublicWorkItem = Omit<WorkItem, 'private_tags'>;

export interface WebhookBody {
  delivery_id: string;
  event: NormalizedEvent;
  work_item: PublicWorkItem | null;
}

const transient = (status: number): boolean => status === 408 || status === 429 || status >= 500;

/** A short, fixed description of a failed attempt: an error's code or name, never its message. */
function failure(error: unknown): string {
  if (!(error instanceof Error)) return 'error';
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : error.name;
}

const backoff = (target: WebhookIntegration, attempt: number): number =>
  Math.min(target.retry.max_delay_ms, target.retry.base_delay_ms * 2 ** (attempt - 1));

function bodyOf(id: string, event: NormalizedEvent, context: DispatchContext): string {
  let item: PublicWorkItem | null = null;
  if (context.work_item !== null) {
    const { private_tags: _private, ...rest } = context.work_item;
    item = rest;
  }
  const body: WebhookBody = { delivery_id: id, event, work_item: item };
  return JSON.stringify(body);
}

export function createWebhookEmitter(options: WebhookEmitterOptions): WebhookEmitter {
  const send = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const queues = new Map<string, Promise<void>>();

  async function attempt(target: WebhookIntegration, id: string, event: NormalizedEvent, body: string): Promise<{ status: number | null; error: string | null }> {
    const secret = options.resolveSecret(target.secret_name);
    if (secret === undefined || secret === '') return { status: null, error: 'signing secret not set' };
    try {
      const res = await send(target.url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(target.timeout_ms),
        headers: { 'content-type': 'application/json', [SIGNATURE_HEADER]: signature(secret, body), [DELIVERY_HEADER]: id, [EVENT_HEADER]: event.event_type },
        body,
      });
      await res.body?.cancel().catch(() => {});
      return { status: res.status, error: null };
    } catch (error) {
      return { status: null, error: failure(error) };
    }
  }

  async function deliver(target: WebhookIntegration, event: NormalizedEvent, context: DispatchContext): Promise<void> {
    const id = deliveryId(target.id, event);
    const body = bodyOf(id, event, context);
    let last: { status: number | null; error: string | null } = { status: null, error: null };
    let attempts = 0;
    while (attempts < target.retry.max_attempts) {
      if (attempts > 0) await sleep(backoff(target, attempts));
      attempts += 1;
      last = await attempt(target, id, event, body);
      if (last.status !== null && last.status >= 200 && last.status < 300) break;
      if (last.status !== null && !transient(last.status)) break;
    }
    const ok = last.status !== null && last.status >= 200 && last.status < 300;
    options.onOutcome?.({ target_id: target.id, delivery_id: id, event_type: event.event_type, ok, attempts, status: last.status, error: ok ? null : last.error ?? `HTTP ${last.status}` });
  }

  return {
    handlerFor(target) {
      return (event, context) => {
        if (!isWorkStateEvent(event.event_type)) return;
        const before = queues.get(target.id) ?? Promise.resolve();
        const done = before.then(() => deliver(target, event, context)).catch(() => {});
        queues.set(target.id, done);
        void done.finally(() => {
          if (queues.get(target.id) === done) queues.delete(target.id);
        });
      };
    },
    async idle() {
      while (queues.size > 0) await Promise.all([...queues.values()]);
    },
  };
}
