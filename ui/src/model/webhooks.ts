// The Webhooks view's model (issue #18): the events picker, the last delivery a subscription card
// shows, and what it says about the signing secret (issue #451), its signing mode and health (issue #3346). Pure; tested from
// test/ui/webhooks.test.ts.
import { EVENT_TYPES } from './event-types.ts';
import type { WebhookDelivery, WebhookSigning, WebhookSigningMode, WebhookView } from './wire.ts';

/** What a subscription may name: "*" (every event) or event types. */
export const EVENT_CHOICES: readonly string[] = ['*', ...EVENT_TYPES];

/** Toggle one choice. "*" stands alone: choosing it drops the rest, choosing a type drops it. */
export function toggleEvent(events: readonly string[], choice: string): string[] {
  if (events.includes(choice)) return events.filter((e) => e !== choice);
  if (choice === '*') return ['*'];
  const next = new Set([...events.filter((e) => e !== '*'), choice]);
  return EVENT_CHOICES.filter((c) => next.has(c));
}

/** The subscription's most recently updated delivery, if any. */
export function lastDelivery(deliveries: readonly WebhookDelivery[], subscriptionId: string): WebhookDelivery | undefined {
  let last: WebhookDelivery | undefined;
  for (const d of deliveries) if (d.subscriptionId === subscriptionId && (!last || d.updatedAt > last.updatedAt)) last = d;
  return last;
}

/**
 * A subscription's signing secret as its card shows it (issue #451): stored in the hopper (and when it
 * changed), read from the runtime variable a subscription from before names, or none; with why it cannot
 * sign, if so. Never the secret: the hopper answers none.
 */
export type SecretState =
  | { kind: 'stored'; changedAt: string; problem?: string }
  | { kind: 'runtime'; variable: string; problem?: string }
  | { kind: 'none'; problem?: string };

export function secretOf(sub: WebhookView): SecretState {
  const problem = sub.secretProblem !== undefined ? { problem: sub.secretProblem } : {};
  if (sub.secretChangedAt !== undefined) return { kind: 'stored', changedAt: sub.secretChangedAt, ...problem };
  if (sub.secretEnv !== undefined) return { kind: 'runtime', variable: sub.secretEnv, ...problem };
  return { kind: 'none', ...problem };
}

/** The signing modes a person picks from (issue #3346, design.md "Signing modes"): each with what the receiver gets. */
export const SIGNING_CHOICES: readonly { mode: WebhookSigningMode; label: string; help: string }[] = [
  { mode: 'hopper', label: 'Hopper', help: 'x-hopper-signature: sha256= HMAC of "<timestamp>.<body>", the time in x-hopper-timestamp' },
  { mode: 'bearer', label: 'Bearer token', help: 'Authorization: Bearer <secret>. The secret itself is sent: an https URL only' },
  { mode: 'github', label: 'GitHub', help: 'X-Hub-Signature-256: sha256= HMAC of the body' },
  { mode: 'standard-webhooks', label: 'Standard Webhooks', help: 'webhook-id, webhook-timestamp, webhook-signature. Type in the receiver\'s whsec_ secret' },
  { mode: 'stripe', label: 'Stripe', help: 't=<unix time>,v1=<HMAC of "<t>.<body>"> in one header' },
];

/** The mode's name as the card shows it; a subscription with none signs as the hopper. */
export function signingLabel(s: WebhookSigning | undefined): string {
  const label = SIGNING_CHOICES.find((c) => c.mode === (s?.mode ?? 'hopper'))?.label ?? 'Hopper';
  return s?.mode === 'stripe' ? `${label} (${s.header ?? 'Stripe-Signature'})` : label;
}

/**
 * What the card says about a subscription's delivery health (issue #3346): nothing while its last attempt went through;
 * the failed attempts in a row and the last error; failing from three, and a 401 or 403 says the receiver refuses it.
 */
export function healthOf(sub: WebhookView): { tone: 'warn' | 'bad'; text: string } | undefined {
  const h = sub.health;
  if (!h || h.failures === 0) return undefined;
  const last = h.lastError ? ` · ${h.lastError}` : '';
  const text = `${h.failures} failed attempt${h.failures === 1 ? '' : 's'} in a row${last}`;
  if (!h.failing) return { tone: 'warn', text };
  const refused = h.lastStatusCode === 401 || h.lastStatusCode === 403 ? ' — the receiver refuses it: check the signing mode and secret' : '';
  return { tone: 'bad', text: `failing: ${text}${refused}` };
}
