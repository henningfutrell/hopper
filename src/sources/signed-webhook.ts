// A signed webhook's job source (issue #3164 part 3, design.md "Signals: signed webhooks"): it reads no service. The
// route keeps each delivery as a Signal (`src/users/signal-webhooks.ts`); at each sync this source lists its Signals in
// Intake: a pending one as a request card (`source.request_opened`, once), a declined one as declined. Approve and
// Decline are a person's, through the Intake route; an approved Signal is offered once, with the text the person
// approved, and its job lands in the waiting room as any job does. Nothing goes out: its reports stay on the job.
// A Signal rule of the user's that approves (part 4) takes a pending Signal it matches in place of a person, at the sync.
import { signalWebhookKey, SIGNED_WEBHOOK, webhookItem, webhookOutcome, webhookRequest } from '../domain/signal-webhook.ts';
import type { SignalFormatId } from '../domain/signal-formats.ts';
import type { IntakeContext, IntakeOutcome, IntakeTrust } from '../domain/intake.ts';
import type { JobSource } from '../domain/ports.ts';
import type { IntakeSignal, SignalRepository } from '../domain/signals.ts';
import { signalRuleFor, type SignalRule } from '../domain/signal-rules.ts';
import type { SourceItem } from '../domain/source-item.ts';
import type { Job } from '../domain/types.ts';

/** How many of its Signals a sync reads: the oldest first. */
const READ = 2000;

export interface SignedWebhookSourceOptions {
  name: string;
  /** Part 12: the kind of its Signals and its own (`mcp-signals`); absent, a signed webhook's. */
  kind?: string;
  /** Part 8: the format of its deliveries; absent, the hopper's own. */
  format?: SignalFormatId;
  executor: string;
  model?: string;
  signals: Pick<SignalRepository, 'withPrefix' | 'byKey' | 'setTrust'>;
  trust: IntakeTrust;
  intake?: Pick<IntakeContext, 'record' | 'requestOpened'>;
  knownKeys(keys: string[]): Set<string>;
  /** The user's Signal rules (part 4), read at each sync; absent: none. */
  rules?: () => readonly SignalRule[];
}

export function createSignedWebhookSource(o: SignedWebhookSourceOptions): JobSource {
  const kind = o.kind ?? SIGNED_WEBHOOK, prefix = signalWebhookKey(o.name, '', kind);
  let outcomes: IntakeOutcome[] = [];
  const textOf = (s: IntakeSignal) => o.trust.approvedText(s.key) ?? { title: s.summary, body: s.payload.text ?? '' };
  const itemOf = (s: IntakeSignal): SourceItem => webhookItem(s, textOf(s), { executor: o.executor, ...(o.model ? { model: o.model } : {}) });
  const own = (key: string): IntakeSignal | undefined => (key.startsWith(prefix) ? o.signals.byKey(key) : undefined);

  return {
    name: o.name,
    kind,
    describe: () => ({ path: `/signals/webhook/${o.name}`, format: o.format ?? 'hopper' }),
    async discover() {
      let signals = o.signals.withPrefix(prefix, READ);
      const rules = o.rules?.() ?? [];
      const ruled = signals.filter((s) => s.trust === 'pending' && signalRuleFor(rules, s, 'approve'));
      for (const s of ruled) {
        const rule = signalRuleFor(rules, s, 'approve')!, request = webhookRequest(s);
        o.trust.autoApprove?.(o.name, s.key, { title: request.title, body: request.body, comments: [] }, request, { rule: 'signal-rule', actor: rule.name });
        o.signals.setTrust(s.key, 'approved');
      }
      if (ruled.length) signals = o.signals.withPrefix(prefix, READ);
      const known = o.knownKeys(signals.map((s) => s.key));
      outcomes = signals.filter((s) => s.trust !== 'approved' || !known.has(s.key)).map(webhookOutcome);
      for (const s of signals.filter((x) => x.trust === 'pending')) {
        const r = webhookRequest(s);
        if (o.intake && !o.intake.requestOpened(s.key, r.hash)) o.intake.record('source.request_opened', { source: o.name, key: s.key, hash: r.hash, author: r.author, why: r.why });
      }
      // Offered once: a Signal that made a job is never offered again by a sync (Run again gives it back).
      return signals.filter((s) => s.trust === 'approved' && s.jobIds.length === 0 && !known.has(s.key)).map(itemOf);
    },
    intake: () => outcomes,
    async intakeAction(action) {
      const done: string[] = [], failed: Record<string, string> = {};
      for (const key of action.keys) {
        const s = own(key);
        if (action.kind !== 'approve' && action.kind !== 'decline') { failed[key] = `a Signal's card takes Approve and Decline only, not ${action.kind}`; continue; }
        if (!s) { failed[key] = `no Signal of ${o.name} has this key`; continue; }
        if (s.trust !== 'pending') { failed[key] = `its card is no longer waiting: ${s.trust}`; continue; }
        const request = webhookRequest(s);
        if (action.hash !== request.hash) { failed[key] = 'the text is not the text shown: read the card again'; continue; }
        if (action.kind === 'approve') o.trust.approve(o.name, key, { title: request.title, body: request.body, comments: [] }, request, action.acting);
        else o.trust.decline(o.name, key, request, action.acting);
        o.signals.setTrust(key, action.kind === 'approve' ? 'approved' : 'declined');
        done.push(key);
      }
      return { done, failed };
    },
    // No outbox: answering none makes the sync loop sync at once after a person's Approve, so its job is made then.
    flushOutbox: async () => ({ due: 0, wrote: [] }),
    check: async () => [],
    report: async (r) => ({ ...(r.job.sourceState?.source ?? {}), reported: r.kind }),
    async rerun(job: Job) {
      const s = own(job.source?.key ?? '');
      if (!s || s.trust !== 'approved') throw new Error(`job ${job.id} is of no approved Signal of ${o.name}`);
      return itemOf(s);
    },
  };
}
