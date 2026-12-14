import { createHmac, timingSafeEqual } from 'node:crypto';
import { DEFAULT_STRIPE_HEADER, type WebhookSigning } from '../domain/webhooks.ts';

const hmac = (key: string | Buffer, text: string, enc: 'hex' | 'base64' = 'hex'): string => createHmac('sha256', key).update(text).digest(enc);

/** `sha256=<hex HMAC-SHA256(secret, "<timestamp>.<rawBody>")>` — the x-hopper-signature value. */
export function sign(secret: string, timestamp: string, rawBody: string): string {
  return 'sha256=' + hmac(secret, `${timestamp}.${rawBody}`);
}

/** Constant-time check of a received signature. For receivers and tests. */
export function verify(secret: string, timestamp: string, rawBody: string, signature: string): boolean {
  const expected = Buffer.from(sign(secret, timestamp, rawBody));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * The headers that sign one send to a webhook subscription in its **signing mode** (issue #3346, design.md "Signing
 * modes"), the secret typed in or made used as is: `hopper` (no mode: a subscription from before) `x-hopper-signature`;
 * `bearer` the secret in `Authorization`; `github` `X-Hub-Signature-256` of the raw body; `standard-webhooks` the three
 * `webhook-*` headers, its key the base64 after an optional `whsec_`, as the scheme's own libraries read the same secret;
 * `stripe` `t=<unix>,v1=<hex>` in its header. `id`: the delivery's id; `timestamp`: unix seconds.
 */
export function signedHeaders(signing: WebhookSigning | undefined, secret: string, m: { id: string; timestamp: string; body: string }): Record<string, string> {
  switch (signing?.mode ?? 'hopper') {
    case 'bearer': return { authorization: `Bearer ${secret}` };
    case 'github': return { 'x-hub-signature-256': `sha256=${hmac(secret, m.body)}` };
    case 'standard-webhooks': {
      const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
      return { 'webhook-id': m.id, 'webhook-timestamp': m.timestamp, 'webhook-signature': `v1,${hmac(key, `${m.id}.${m.timestamp}.${m.body}`, 'base64')}` };
    }
    case 'stripe': return { [(signing?.header ?? DEFAULT_STRIPE_HEADER).toLowerCase()]: `t=${m.timestamp},v1=${hmac(secret, `${m.timestamp}.${m.body}`)}` };
    default: return { 'x-hopper-signature': sign(secret, m.timestamp, m.body) };
  }
}
