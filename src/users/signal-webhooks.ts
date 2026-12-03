// One user's signed webhooks (issue #3164 part 3, design.md "Signals: signed webhooks"): each `signed-webhook` job source
// the user's plugins config names, its signing secret — a system secret of the user's vault, made by the hopper and
// answered once, a second make rotates it — and each delivery, taken only when its signature holds under that secret:
// kept as a Signal once per its id (a delivery sent again is the kept one, on any hopper of the database), pending.
// The check is node:crypto's HMAC and timingSafeEqual, as for GitHub's deliveries (`signatureHolds`).
import { randomBytes, randomUUID } from 'node:crypto';
import type { Clock } from '../domain/ports.ts';
import { signalDelivery, signalSignatureHolds, signalWebhookSecret, SIGNAL_SIGNATURE_HEADER, SIGNAL_WEBHOOK_PATH, SIGNED_WEBHOOK, webhookSignal } from '../domain/signal-webhook.ts';
import type { SourceStatus } from '../domain/sources.ts';
import type { UserStore } from '../domain/store.ts';
import { DEFAULT_WAITING_ROOM, effectiveRoom } from '../domain/waiting-room.ts';
import { signalRuleFor } from '../domain/signal-rules.ts';
import { SecretUnreadable } from '../secrets/sealer.ts';
import type { SystemSecrets } from '../vault/system.ts';

/** One signed webhook as a person sees it: where to send, and its secret's metadata, never its value. */
export interface SignalWebhookView {
  source: string;
  path: string;
  header: string;
  secret: { set: boolean; setBy?: string; setAt?: string; last4?: string };
}

/** A change refused: 404, no such source; 503, no secret can be kept now (no master key). */
export type SignalWebhookChange = (SignalWebhookView & { generatedSecret?: string }) | { refused: 404 | 503; error: string };

/** What a delivery came to: `none`, no source of that name with a secret here; `refused`, the signature does not hold. */
export type SignalReceipt =
  | { kind: 'none' } | { kind: 'refused'; why: string }
  | { kind: 'taken'; status: 200 | 202 | 400 | 503; body: Record<string, unknown> };

export interface SignalWebhooks {
  view(): { webhooks: SignalWebhookView[]; problem?: string };
  /** `make`: a new secret, answered once (a second make rotates it); `remove`: none, so the source takes nothing. */
  change(source: string, action: 'make' | 'remove', by: string): SignalWebhookChange;
  receive(source: string, headers: Record<string, string | string[] | undefined>, body: Buffer): SignalReceipt;
}

const header = (h: Record<string, string | string[] | undefined>, name: string): string | undefined => {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
};

export function createSignalWebhooks(o: {
  system: Pick<SystemSecrets, 'open' | 'meta' | 'keep' | 'drop' | 'problem'>;
  store: Pick<UserStore, 'signals' | 'settings'>;
  sources: () => SourceStatus[];
  clock: Clock;
}): SignalWebhooks {
  const names = (): string[] => o.sources().filter((s) => s.kind === SIGNED_WEBHOOK).map((s) => s.name);
  const viewOf = (source: string): SignalWebhookView => {
    const meta = o.system.meta(signalWebhookSecret(source));
    return {
      source, path: `${SIGNAL_WEBHOOK_PATH}/${source}`, header: SIGNAL_SIGNATURE_HEADER,
      secret: meta ? { set: true, setBy: meta.setBy, setAt: meta.setAt, ...(meta.last4 ? { last4: meta.last4 } : {}) } : { set: false },
    };
  };
  return {
    view() {
      const problem = o.system.problem();
      return { webhooks: names().map(viewOf), ...(problem ? { problem } : {}) };
    },
    change(source, action, by) {
      if (!names().includes(source)) return { refused: 404, error: `no signed-webhook job source ${source}: add one to the plugins config first` };
      if (action === 'remove') { o.system.drop(signalWebhookSecret(source), by); return viewOf(source); }
      const problem = o.system.problem();
      if (problem) return { refused: 503, error: problem };
      const value = randomBytes(32).toString('hex');
      const r = o.system.keep(signalWebhookSecret(source), value, by, { rotated: true });
      if (!r.ok) return { refused: 503, error: r.error };
      return { ...viewOf(source), generatedSecret: value };
    },
    receive(source, headers, body) {
      if (!names().includes(source)) return { kind: 'none' };
      let secret: string | undefined;
      try {
        secret = o.system.open(signalWebhookSecret(source), 'a signed webhook delivery');
      } catch (e) {
        if (e instanceof SecretUnreadable) return { kind: 'taken', status: 503, body: { error: 'the signing secret cannot be opened' } };
        throw e;
      }
      if (secret === undefined) return { kind: 'none' };
      const signature = header(headers, SIGNAL_SIGNATURE_HEADER);
      if (!signalSignatureHolds(secret, body, signature)) return { kind: 'refused', why: signature === undefined ? 'no signature' : 'the signature does not hold' };
      let json: unknown;
      try {
        json = JSON.parse(body.toString('utf8'));
      } catch {
        return { kind: 'taken', status: 400, body: { error: 'the body is no JSON' } };
      }
      const parsed = signalDelivery.safeParse(json);
      if (!parsed.success) return { kind: 'taken', status: 400, body: { error: parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') } };
      const room = effectiveRoom(o.store.settings.getWaitingRoom() ?? DEFAULT_WAITING_ROOM, { source: { source, kind: SIGNED_WEBHOOK, key: '', ...(parsed.data.repo ? { repo: parsed.data.repo } : {}) } });
      const draft = webhookSignal(source, parsed.data, room);
      // A hot Signal rule (part 4) marks the Signal hot; its job's fast path is given at intake (`recordSignal`).
      if (signalRuleFor(o.store.settings.getSignalRules()?.rules ?? [], draft, 'hot')) draft.hot = true;
      const { signal, replayed } = o.store.signals.record(draft, `sig_${randomUUID()}`, o.clock.now().toISOString());
      return { kind: 'taken', status: replayed ? 200 : 202, body: { signal: signal.id, key: signal.key, ...(replayed ? { replayed: true } : {}) } };
    },
  };
}
