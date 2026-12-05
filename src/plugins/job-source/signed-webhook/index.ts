// signed-webhook: a signal source (issue #3164 part 3, design.md "Signals: signed webhooks"). Each instance takes
// deliveries at POST /signals/webhook/<its name>, signed with its signing secret — made in its user's vault through
// POST /ui/api/signal-webhooks, shown once —, keeps each as a Signal, once per delivery id, and lists it in Intake as a
// request card. A person's Approve makes its job. `format` (part 8): the Signal format its deliveries go through (issue #3294 part 6: a `signal-format` plugin instance, by its name in the plugins config) — `hopper`, or a provider's alerts (`sentry`, `pagerduty`; part 9: `cloudwatch`, `dynatrace`), or a chat (part 10: `slack`, `teams`), or a meeting (part 11: `zoom`, `transcript`), or one of the admin's. Off until an instance is added to the plugins config and its secret made.
import { createSignedWebhookSource } from '../../../sources/signed-webhook.ts';
import { SIGNED_WEBHOOK } from '../../../domain/signal-webhook.ts';
import type { PluginDefinition } from '../../sdk.ts';

export interface SignedWebhookOptions { enabled: boolean; pollSeconds: number; executor: string; model: string | null; format: string }

export function signedWebhookPlugin(): PluginDefinition<'job-source', SignedWebhookOptions> {
  return {
    id: SIGNED_WEBHOOK,
    role: 'job-source',
    describe: 'Signed webhook deliveries from any service, kept as Signals; each a request card a person approves',
    options: (z) => z.object({
      enabled: z.boolean().default(true),
      pollSeconds: z.number().int().min(10).max(3600).default(60),
      executor: z.string().min(1).default('herdr-claude'),
      model: z.string().min(1).nullable().default(null),
      // Part 8: what its deliveries look like and how they are signed. Issue #3294 part 6: a Signal format instance's name.
      format: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'a Signal format instance\'s name').default('hopper'),
    }).strict(),
    detect: async () => ({ status: 'available', detail: 'deliveries at POST /signals/webhook/<instance name>' }),
    create(ctx, o) {
      if (!o.enabled || !ctx.signals) return { disabled: { kind: SIGNED_WEBHOOK, detail: {} } };
      const intake = ctx.intake(ctx.instanceName);
      const source = createSignedWebhookSource({
        name: ctx.instanceName, format: o.format, executor: o.executor, ...(o.model ? { model: o.model } : {}), signals: ctx.signals, trust: ctx.intakeTrust,
        ...(intake ? { intake } : {}), knownKeys: ctx.knownKeys,
        ...(ctx.signalRules ? { rules: ctx.signalRules } : {}),
      });
      return { source, pollMs: o.pollSeconds * 1000 };
    },
  };
}

export default signedWebhookPlugin();
