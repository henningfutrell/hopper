// How an engine webhook is signed (issue #3594): the work state changes it carries, its headers, the HMAC-SHA256
// signature over the raw body bytes and the delivery id, the same for every attempt of one event to one endpoint.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { NormalizedEvent } from './types.ts';

/** The canonical work state changes an engine webhook carries; no other event leaves the engine by webhook. */
export const WORK_STATE_EVENT_TYPES = [
  'work_item.created',
  'work_item.updated',
  'work_item.state_changed',
  'link.changed',
  'draft.created',
  'outbound.approved',
] as const;
export type WorkStateEventType = (typeof WORK_STATE_EVENT_TYPES)[number];

export const isWorkStateEvent = (type: string): type is WorkStateEventType => (WORK_STATE_EVENT_TYPES as readonly string[]).includes(type);

/** `sha256=<hex HMAC-SHA256 of the raw body>`. */
export const SIGNATURE_HEADER = 'x-work-engine-signature';
/** The delivery id: a receiver that saw it before has the delivery already. */
export const DELIVERY_HEADER = 'x-work-engine-delivery';
/** The event type the delivery carries. */
export const EVENT_HEADER = 'x-work-engine-event';

export function signature(secret: string, rawBody: string | Uint8Array): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}

/** Constant-time check of a received signature, for receivers and tests. */
export function verifySignature(secret: string, rawBody: string | Uint8Array, header: string): boolean {
  const expected = Buffer.from(signature(secret, rawBody));
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The delivery id of one event to one endpoint: from the endpoint's id and the event's idempotency key. */
export function deliveryId(targetId: string, event: NormalizedEvent): string {
  const hash = createHash('sha256').update(JSON.stringify([targetId, event.source, event.source_event_key])).digest('hex');
  return `wed_${hash.slice(0, 32)}`;
}
