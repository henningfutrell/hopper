// Webhook types beside types.ts (re-exported from it).
import type { EventType } from './event-types.ts';

/**
 * A UI edit of the webhook subscriptions (POST /ui/api/webhooks, issue #18): one row of the store's
 * table, the only place they are kept (issue #78). `name` is the key: never changed. The signing secret
 * is the hopper's own (issue #451): `add` takes one typed in, or the hopper makes one; `replace` stores a
 * new one typed in; `rotate` has the hopper make a new one. It is kept sealed and never answered back,
 * except a secret the hopper made, in the answer to the edit that made it.
 */
export type WebhooksEdit =
  | { action: 'add'; name: string; url: string; events: string[]; active?: boolean; secret?: string; signing?: WebhookSigning }
  | { action: 'edit'; name: string; url?: string; events?: string[]; active?: boolean; signing?: WebhookSigning }
  | { action: 'replace'; name: string; secret: string }
  | { action: 'rotate'; name: string }
  | { action: 'remove'; name: string };

/**
 * How a subscription's sends are signed, so a receiver of a common scheme takes them (issue #3346, design.md "Signing
 * modes"): `hopper` (`x-hopper-signature` of "<timestamp>.<body>", the default), `bearer` (`Authorization: Bearer
 * <secret>`), `github` (`X-Hub-Signature-256` of the body), `standard-webhooks` (`webhook-id`, `webhook-timestamp`,
 * `webhook-signature`), `stripe` (`t=<unix>,v1=<hex>` in one header). The signing secret is used as is in every mode.
 */
export const WEBHOOK_SIGNING_MODES = ['hopper', 'bearer', 'github', 'standard-webhooks', 'stripe'] as const;
export type WebhookSigningMode = typeof WEBHOOK_SIGNING_MODES[number];
/** `header`: only for `stripe`, the header its signature goes in (default `Stripe-Signature`). */
export interface WebhookSigning { mode: WebhookSigningMode; header?: string }
export const DEFAULT_STRIPE_HEADER = 'Stripe-Signature';

/** Consecutive failed attempts after which a subscription is **failing** (issue #3346): `webhook.delivery_failing`, once. */
export const WEBHOOK_FAILING_AFTER = 3;

/**
 * A subscription's **delivery health** (issue #3346): its consecutive failed attempts (reset by one that went through),
 * `failing` from WEBHOOK_FAILING_AFTER of them, the last failure's status code, error and time, and the last delivery that
 * went through. Send test changes none of it.
 */
export interface WebhookHealth {
  failures: number;
  failing: boolean;
  lastStatusCode?: number;
  lastError?: string;
  lastFailureAt?: string;
  lastDeliveredAt?: string;
}

/** One attempt's outcome, for a subscription's health: `ok`, or the receiver's status code and the error. */
export type WebhookAttempt = { ok: true } | { ok: false; statusCode?: number; error: string };

export type DeliveryStatus = 'pending' | 'retrying' | 'delivered' | 'failed';

export interface WebhookDelivery {
  id: string;
  subscriptionId: string;
  eventSeq: number;
  eventType: EventType;
  status: DeliveryStatus;
  attempts: number;
  lastStatusCode?: number;
  lastError?: string;
  nextAttemptAt?: string;
  createdAt: string;
  updatedAt: string;
}
