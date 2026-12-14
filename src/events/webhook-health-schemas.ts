// A webhook subscription's delivery health (issue #3346, design.md "Delivery health"): failing after consecutive failed
// attempts, and recovered at the first that goes through after. Part of EVENT_SCHEMAS (schemas.ts), with its docs (docs.ts)
// and examples (examples.ts).
import { z } from 'zod';

export const WEBHOOK_HEALTH_EVENT_SCHEMAS = {
  'webhook.delivery_failing': z.strictObject({ subscription: z.string(), failures: z.number().int(), statusCode: z.number().int().optional(), error: z.string() }),
  'webhook.delivery_recovered': z.strictObject({ subscription: z.string(), failures: z.number().int() }),
} as const;

/** Its part of the event reference (docs.ts). */
export const WEBHOOK_HEALTH_EVENT_DOCS = {
  'webhook.delivery_failing': 'A webhook subscription is failing (issue #3346): its deliveries failed `failures` (3) attempts in a row — the receiver did not answer 2xx, or did not answer —; `statusCode` and `error` are the last one\'s. Recorded once, until a delivery goes through. A 401 or 403 says the receiver refuses the signature: check its signing mode and secret on Settings → Webhooks, and Send test there to see its answer. Never the URL or the secret.',
  'webhook.delivery_recovered': 'A failing webhook subscription delivered again (issue #3346): the first attempt that went through after `failures` failed in a row.',
} as const;

/** Its examples (examples.ts). */
export const WEBHOOK_HEALTH_EVENT_EXAMPLES = {
  'webhook.delivery_failing': { subscription: 'grok-bot', failures: 3, statusCode: 401, error: 'HTTP 401' },
  'webhook.delivery_recovered': { subscription: 'grok-bot', failures: 4 },
} as const;
